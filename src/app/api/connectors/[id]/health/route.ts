import { getCurrentUser } from "@/lib/session";
import { errorResponse } from "@/utils/api-response";
import asaw from "@/utils/asaw";
import {
	healthCheckTelemetrySource,
	validateTelemetrySourceAISignal,
} from "@/lib/telemetry-source-crud";
import { isConnectorId, withConnectorAccess, withConnectorAudit } from "@/lib/access/connector-route";
import {
	healthCheckMemoryConnector,
	isMemoryConnectorId,
} from "@/lib/platform/connectors/memory/crud";
import {
	healthCheckScannerConnector,
	isScannerConnectorId,
} from "@/lib/platform/connectors/scanner/crud";

import { healthCheckDocumentConnector } from "@/lib/platform/connectors/documents/crud";
import { isDocumentConnectorId } from "@/lib/platform/connectors/documents/descriptors";
import { familyForId, testPullConnector } from "@/lib/platform/connectors/pull/families";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import {
	isDatabaseConnectorId,
	testDatabaseConfigConnection,
} from "@/lib/platform/clickhouse/test-connection";
import { CLICKHOUSE_CONNECTOR_TEST_NOT_FOUND, CONNECTOR_INVALID_ID } from "@/constants/messages/en";
import { withResolvedParams } from "@/lib/next/route-params";

const DEFAULT_PROBE_MS = 60 * 60 * 1000;

function telemetrySourceId(id: string) {
	return id.startsWith("telemetry:") ? id.slice("telemetry:".length) : id;
}

async function healthAndValidate(id: string) {
	// SHIELD: a ClickHouse row tests its own configuration, not the active one.
	if (isDatabaseConnectorId(id)) {
		const [healthErr, health] = await asaw(testDatabaseConfigConnection(id));
		if (healthErr) {
			const notFound = String(healthErr).includes(CLICKHOUSE_CONNECTOR_TEST_NOT_FOUND);
			return errorResponse(healthErr, "Connector health check failed", notFound ? 404 : 400);
		}
		return Response.json({ health, validation: { supported: false } });
	}
	if (!isConnectorId(id)) return Response.json({ err: CONNECTOR_INVALID_ID }, { status: 400 });
	if (isMemoryConnectorId(id)) {
		const [healthErr, health] = await asaw(healthCheckMemoryConnector(id));
		if (healthErr) return errorResponse(healthErr, "Connector health check failed");
		return Response.json({
			health,
			validation: { supported: false },
		});
	}
	const family = familyForId(id);
	if (family) {
		const [healthErr, health] = await asaw(testPullConnector(family, id));
		if (healthErr) return errorResponse(healthErr, "Connector sync failed");
		return Response.json({ health, validation: { supported: false } });
	}
	if (isDocumentConnectorId(id)) {
		const [healthErr, health] = await asaw(healthCheckDocumentConnector(id));
		if (healthErr) return errorResponse(healthErr, "Connector health check failed");
		return Response.json({ health, validation: { supported: false } });
	}
	if (isScannerConnectorId(id)) {
		const [healthErr, health] = await asaw(healthCheckScannerConnector(id));
		if (healthErr) return errorResponse(healthErr, "Connector health check failed");
		return Response.json({
			health,
			validation: { supported: false },
		});
	}

	const sourceId = telemetrySourceId(id);
	const [healthErr, health] = await asaw(healthCheckTelemetrySource(sourceId));
	if (healthErr) return errorResponse(healthErr, "Connector health check failed");

	const end = new Date();
	const start = new Date(end.getTime() - DEFAULT_PROBE_MS);
	const [validateErr, validation] = await asaw(
		validateTelemetrySourceAISignal(sourceId, { start, end })
	);
	if (validateErr) {
		return errorResponse(validateErr, "Connector AI validation failed");
	}

	return Response.json({ health, validation });
}

async function POSTHandler(
	_request: Request,
	{ params }: { params: { id: string } }
) {
	const user = await getCurrentUser();
	if (!user) return Response.json("Unauthorized", { status: 401 });
	return healthAndValidate(params.id);
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
// For a pull connector the "health check" runs a sync, so it is a POST only:
// GET is not exported, which keeps every GET read-only and every test audited.
export const POST = withResolvedParams(withConnectorAudit(withConnectorAccess("test", withDemoReadOnly(POSTHandler, { allMethods: true }))));
