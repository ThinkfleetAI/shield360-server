/**
 * Connector route protection and audit.
 *
 * Connectors hold third-party credentials, so every connector route names the
 * permission its action needs and the caller's role (the project role where
 * one applies) has to grant it:
 *
 *   read                         connector.read    connectors, their settings and bindings
 *   summary                      db_config.read    what every member's views need: which
 *                                                  data sources exist and serve which signal,
 *                                                  and the connector type catalog — never a
 *                                                  connector's settings or credentials
 *   create, update, delete,
 *   test, bind                   connector.manage
 *
 * A monitoring provider's staff hold neither connector permission
 * (rbac/catalog.ts PROVIDER_PERMISSIONS), and the provider request guard
 * refuses every change route to them (lib/managed/access.ts).
 *
 * withConnectorAudit records every change (never a body, so never a
 * credential) and refuses changes to a closing organisation.
 */
import { requireRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { guardLicensedChange } from "@/lib/licensing/enforcement";

export type ConnectorAction = "read" | "summary" | "create" | "update" | "delete" | "test" | "bind";

export const CONNECTOR_ACCESS_KEYS: Record<ConnectorAction, string> = {
	read: "connector.read",
	summary: "db_config.read",
	create: "connector.manage",
	update: "connector.manage",
	delete: "connector.manage",
	test: "connector.manage",
	bind: "connector.manage",
};

type RouteHandler = (request: any, context: any) => Promise<Response> | Response;

export function withConnectorAccess<THandler>(
	action: ConnectorAction,
	handler: THandler
): THandler {
	const key = CONNECTOR_ACCESS_KEYS[action];
	// SHIELD: licensing — an unlicensed self-hosted deployment refuses changes
	// (connection tests count as reads there; lib/licensing/enforcement.ts).
	const licensed = guardLicensedChange(action === "summary" ? "read" : action, handler) as unknown as RouteHandler;
	const wrapped = async (request: Request, context: any) => {
		const denied = await requireRouteAccess(key, request);
		if (denied) return denied;
		return licensed(request, context);
	};
	return wrapped as unknown as THandler;
}

export function withConnectorAudit<THandler>(handler: THandler): THandler {
	return withAudit(handler as unknown as RouteHandler) as unknown as THandler;
}

/** Whether the caller may see connectors' settings, not only the summary. */
export async function canReadConnectorDetails(request?: Request): Promise<boolean> {
	const { hasPermission } = await import("@/lib/rbac/permissions");
	return hasPermission(CONNECTOR_ACCESS_KEYS.read, request).catch(() => false);
}

/** Whether the caller may change connectors, so a page can disable what it may not. */
export async function canManageConnectors(request?: Request): Promise<boolean> {
	const { hasPermission } = await import("@/lib/rbac/permissions");
	return hasPermission(CONNECTOR_ACCESS_KEYS.create, request).catch(() => false);
}

/**
 * A data source as a caller without connector.read sees it: enough to pick it
 * for a widget or show which signal it serves, nothing about how to reach it.
 */
export function connectorSummary(row: Record<string, unknown>) {
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		category: row.category ?? "datasource",
		environment: row.environment,
		signals: row.signals,
		isDefault: row.isDefault,
	};
}

/**
 * A connector id as the routes accept it: `memory:…`, `telemetry:…`,
 * `database:…`, a family prefix, or a bare telemetry source id.
 */
const CONNECTOR_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/;

export function isConnectorId(value: unknown): value is string {
	return typeof value === "string" && CONNECTOR_ID.test(value);
}

/** The parsed body when it is a JSON object, else null (the caller answers 400). */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
	try {
		const body = await request.json();
		return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}
