import { getCurrentUser } from "@/lib/session";
import { errorResponse } from "@/utils/api-response";
import asaw from "@/utils/asaw";
import { createTelemetrySource } from "@/lib/telemetry-source-crud";
import { upsertDBConfig } from "@/lib/db-config";
import { NextRequest } from "next/server";
import {
	canManageConnectors,
	canReadConnectorDetails,
	connectorSummary,
	isConnectorId,
	readJsonObject,
	withConnectorAccess,
	withConnectorAudit,
} from "@/lib/access/connector-route";
import { connectorIconPath } from "@/lib/platform/connectors/icons";
import {
	getCurrentOrganisation,
	getCurrentProjectForOrganisation,
} from "@/lib/organisation";
import { listProjectConnectorInstances } from "@/lib/platform/connectors/instances";
import { isVisibleConnectorType } from "@/lib/platform/connectors/visible-types";
import { validateOpenPlaitClickHouseConnection } from "@/lib/platform/openplait";
import {
	normalizeTelemetryTables,
	prepareClickHouseEndpoint,
	type ClickHouseEndpoint,
} from "@/lib/platform/clickhouse/endpoint";
import { availableConnectorTypeDescriptors } from "@/lib/platform/connectors/catalog";
import {
	createMemoryConnector,
	isMemoryConnectorType,
} from "@/lib/platform/connectors/memory/crud";
import {
	createScannerConnector,
	isScannerConnectorType,
} from "@/lib/platform/connectors/scanner/crud";
import { fireConnectorCreateTelemetry } from "@/helpers/server/connector-analytics";
import { createDocumentConnector } from "@/lib/platform/connectors/documents/crud";
import { isDocumentConnectorType } from "@/lib/platform/connectors/documents/descriptors";
import { familyFor } from "@/lib/platform/connectors/pull/families";
import {
	canManageDataStore,
	managedDataStore,
	refuseManagedDataStoreChange,
} from "@/lib/access/platform-admin";
// SHIELD: Shield360 Cloud keeps telemetry only in Shield360-managed ClickHouse.
import { byoEnvironmentsOf, refuseByoClickHouse } from "@/lib/tenancy/byo-clickhouse-server";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { CONNECTOR_INVALID_ID, CONNECTOR_INVALID_JSON } from "@/constants/messages/en";

/**
 * Generic connector endpoint. Datasource instances are exposed through the
 * connector contract while legacy repositories remain compatibility stores
 * for existing platform features. Memory connectors persist on ConnectorInstance.
 */
async function GETHandler(request: NextRequest) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const organisation = await getCurrentOrganisation();
	const project = organisation?.id
		? await getCurrentProjectForOrganisation(organisation.id)
		: null;
	if (!project?.id) return Response.json({ connectors: [] });
	const [err, connectors] = await asaw(listProjectConnectorInstances(project.id));
	if (err) return errorResponse(err, "Failed to list connectors");
	// SHIELD: connector permissions — without connector.read a member sees the
	// project's data sources by name, type and signal (enough to pick one for a
	// widget), never a connector's settings, other categories or the catalog.
	// SHIELD: connector permissions — the page disables what this caller may not change.
	const canManage = await canManageConnectors(request);
	if (!(await canReadConnectorDetails(request))) {
		return Response.json({
			connectors: ((connectors || []) as Array<Record<string, unknown>>)
				.filter((connector) => isVisibleConnectorType(connector.type) && String(connector.category || "datasource") === "datasource")
				.map((connector) => ({
					...connectorSummary(connector),
					icon: connectorIconPath(String(connector.type || "")),
					scope: "project",
				})),
			availableTypeDescriptors: [],
			dataStore: { managed: managedDataStore(), editable: false, byoEnvironments: [] },
			canManage,
		});
	}
	// SHIELD: in the cloud the ClickHouse rows are the platform's. They stay in
	// the list, because signal routing targets them, but the page is told they
	// are managed and the option to add another is withheld from everyone but a
	// platform administrator.
	const managed = managedDataStore();
	const showDataStoreControls = await canManageDataStore();
	// SHIELD: four-pillar billing (OWNER 2026-11-18) — in the cloud nobody is
	// offered a ClickHouse of their own to add; environments still on one are
	// named (never their server) to whoever may manage data sources.
	const byoEnvironments = managed && !(await requireCurrentOrganisationPermission("db_config.manage"))
		? await byoEnvironmentsOf(project.id).catch(() => [])
		: [];
	return Response.json({
		connectors: ((connectors || []) as Array<Record<string, unknown>>).filter((connector) => isVisibleConnectorType(connector.type)).map((connector) => {
			const { secretRef: _secretRef, ...safeConnector } = connector;
			return {
			...safeConnector,
			icon: connectorIconPath(String(connector.type || "")),
			category: String(connector.category || "datasource"),
			scope: "project",
		};
		}),
		availableTypeDescriptors: availableConnectorTypeDescriptors().filter(
			(descriptor) => descriptor.type !== "clickhouse" || (showDataStoreControls && !managed)
		),
		dataStore: { managed, editable: showDataStoreControls, byoEnvironments },
		canManage,
	});
}

async function POSTHandler(request: NextRequest) {
	const startTimestamp = Date.now();
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	const body = await readJsonObject(request);
	if (!body) return Response.json({ err: CONNECTOR_INVALID_JSON }, { status: 400 });
	if (body.id !== undefined && !isConnectorId(body.id)) {
		return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });
	}
	const category = String(body.category || "");
	const type = String(body.type || "");
	const environment = String(body.environment || "production");
	if (category === "memory" || isMemoryConnectorType(type)) {
		const [err, connector] = await asaw(createMemoryConnector(body));
		if (err) {
			fireConnectorCreateTelemetry({
				success: false,
				type: type || "memory",
				environment,
				startTimestamp,
			});
			return errorResponse(err, "Failed to create connector");
		}
		fireConnectorCreateTelemetry({
			success: true,
			type: String((connector as { type?: string })?.type || type || "memory"),
			environment,
			startTimestamp,
		});
		return Response.json(connector);
	}
	if (category === "scanner" || isScannerConnectorType(type)) {
		const [err, connector] = await asaw(createScannerConnector(body));
		if (err) {
			fireConnectorCreateTelemetry({
				success: false,
				type: type || "scanner",
				environment,
				startTimestamp,
			});
			return errorResponse(err, "Failed to create connector");
		}
		fireConnectorCreateTelemetry({
			success: true,
			type: String((connector as { type?: string })?.type || type || "scanner"),
			environment,
			startTimestamp,
		});
		return Response.json(connector);
	}
	if (category === "documents" || isDocumentConnectorType(type)) {
		const [err, connector] = await asaw(createDocumentConnector(body));
		fireConnectorCreateTelemetry({ success: !err, type: type || "documents", environment, startTimestamp });
		if (err) return errorResponse(err, "Failed to create connector");
		return Response.json(connector);
	}
	const family = familyFor(category, type);
	if (family) {
		const [err, connector] = await asaw(family.crud.create(body));
		fireConnectorCreateTelemetry({ success: !err, type: type || family.category, environment, startTimestamp });
		if (err) return errorResponse(err, "Failed to create connector");
		return Response.json(connector);
	}
	if (category && category !== "datasource") {
		return Response.json(
			{ err: `Connector category is not available in CE: ${String(body.category)}` },
			{ status: 400 }
		);
	}
	if (body.type === "clickhouse") {
		// SHIELD: the platform's data store; see platform-admin.ts.
		const managedRefusal = await refuseManagedDataStoreChange();
		if (managedRefusal) return managedRefusal;
		const settings = body.settings && typeof body.settings === "object"
			? body.settings as Record<string, unknown>
			: {};
		const credentials = body.credentials && typeof body.credentials === "object"
			? body.credentials as Record<string, unknown>
			: {};
		// SHIELD: normalise the endpoint (https://, TLS switch, TLS ports) and
		// run the SSRF check on the final URL before anything connects to it;
		// check the table names before anything is saved.
		let endpoint: ClickHouseEndpoint;
		try {
			endpoint = await prepareClickHouseEndpoint({
				host: settings.host,
				port: settings.port,
				secure: settings.secure,
			});
			normalizeTelemetryTables(settings);
		} catch (error) {
			fireConnectorCreateTelemetry({
				success: false,
				type: "clickhouse",
				environment,
				startTimestamp,
			});
			return Response.json(
				{ err: error instanceof Error ? error.message : String(error) },
				{ status: 400 }
			);
		}
		// SHIELD: in Shield360 Cloud a config may not point at a customer's own ClickHouse.
		const byoRefusal = await refuseByoClickHouse({ host: endpoint.host, port: endpoint.port, id: body.id });
		if (byoRefusal) {
			fireConnectorCreateTelemetry({ success: false, type: "clickhouse", environment, startTimestamp });
			return byoRefusal;
		}
		const [validationErr] = await asaw(
			validateOpenPlaitClickHouseConnection({
				host: endpoint.host,
				port: endpoint.port,
				database: String(settings.database || ""),
				username: String(settings.username || ""),
				password: String(credentials.password || ""),
				query: String(settings.query || ""),
			})
		);
		if (validationErr) {
			fireConnectorCreateTelemetry({
				success: false,
				type: "clickhouse",
				environment,
				startTimestamp,
			});
			return errorResponse(
				validationErr,
				"Failed to validate ClickHouse connector through OpenPlait"
			);
		}
		const [dbErr] = await asaw(upsertDBConfig({
			name: body.name,
			environment: body.environment,
			username: settings.username,
			host: endpoint.host,
			port: endpoint.port,
			database: settings.database,
			query: settings.query,
			password: credentials.password,
			tracesTable: settings.tracesTable,
			logsTable: settings.logsTable,
			metricsTable: settings.metricsTable,
		} as any, typeof body.id === "string" ? body.id : undefined));
		if (dbErr) {
			fireConnectorCreateTelemetry({
				success: false,
				type: "clickhouse",
				environment,
				startTimestamp,
			});
			return errorResponse(dbErr, "Failed to save ClickHouse connector");
		}
		const organisation = await getCurrentOrganisation();
		const project = organisation?.id
			? await getCurrentProjectForOrganisation(organisation.id)
			: null;
		const refreshed = project?.id ? await listProjectConnectorInstances(project.id) : [];
		const connector = refreshed.find((item) =>
			item.type === "clickhouse" &&
			item.name === String(body.name || "") &&
			(item.environment || "production") === String(body.environment || "production")
		);
		fireConnectorCreateTelemetry({
			success: true,
			type: "clickhouse",
			environment,
			startTimestamp,
		});
		return Response.json({
			...(connector || { name: body.name, type: "clickhouse", environment: body.environment }),
			category: "datasource",
			scope: "project",
		});
	}
	const [err, source] = await asaw(createTelemetrySource(body));
	if (err) {
		fireConnectorCreateTelemetry({
			success: false,
			type: type || "unknown",
			environment,
			startTimestamp,
		});
		return errorResponse(err, "Failed to create connector");
	}
	fireConnectorCreateTelemetry({
		success: true,
		type: String((source as { type?: string })?.type || type),
		environment,
		startTimestamp,
	});
	return Response.json({ ...source, category: "datasource", scope: "project" });
}

// SHIELD: connector permissions — the summary for every member; settings need connector.read (above).
export const GET = withConnectorAccess("summary", GETHandler);
export const POST = withConnectorAudit(withConnectorAccess("create", POSTHandler));
