import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import {
	catalogClassOf,
	clearAppClass,
	listAppClassOverrides,
	organisationOf,
	parseAppClassOverride,
	parseAppClassTarget,
	setAppClass,
} from "@/lib/platform/governance/inventory/app-class-overrides";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: AI inside installed apps — a reviewer's classification of an
// application in this environment, overriding the AI catalogue here only.
//
// GET    /api/governance/inventory/app-class — the environment's classifications.
// POST   { identifiers: [...] | name, class: ai_tool | ai_built_in | not_ai, vendor? }
// DELETE { identifiers: [...] | name } — back to the catalogue's class.
//
// All act on the caller's own database config; a config id in the request is
// refused as an unknown field. Changes need inventory.manage and are audited
// with what the catalogue said, so an override is visible as one.

async function GETHandler(_request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		return Response.json({ data: { overrides: await listAppClassOverrides(session.databaseConfigId) } });
	} catch (err) {
		consoleLog(`App classifications could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, input] = parseAppClassOverride(parsed.data);
	if (err || !input) return Response.json({ err }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const organisationId = await organisationOf(session.databaseConfigId);
	if (!organisationId) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404 });
	const entries = await setAppClass({ organisationId, databaseConfigId: session.databaseConfigId, userId: session.userId }, input);
	if (!entries.length) return Response.json({ err: m.INVENTORY_APP_CLASS_INVALID }, { status: 400 });
	for (const entry of entries) {
		const kind = entry.kind === "installed_app" ? "installed_app" : "app";
		await recordAuditEvent({
			action: "inventory.app_class.set",
			category: "change",
			targetType: "analyst_catalog_entry",
			targetId: entry.id,
			metadata: { tenantId: session.databaseConfigId, kind, name: entry.name, class: input.class, vendor: entry.vendor, catalogClass: catalogClassOf(kind, entry.name) },
		});
	}
	return Response.json({ data: { overrides: await listAppClassOverrides(session.databaseConfigId) } });
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.INVENTORY_APP_CLASS_INVALID }, { status: 400 });
	const [err, target] = parseAppClassTarget(body as Record<string, unknown>, []);
	if (err || !target) return Response.json({ err }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const removed = await clearAppClass(session.databaseConfigId, target);
	if (!removed.length) return Response.json({ err: m.INVENTORY_APP_CLASS_NOT_FOUND }, { status: 404 });
	for (const entry of removed) {
		await recordAuditEvent({
			action: "inventory.app_class.clear",
			category: "change",
			targetType: "analyst_catalog_entry",
			targetId: entry.id,
			metadata: { tenantId: session.databaseConfigId, kind: entry.kind, name: entry.name, previousStatus: entry.status },
		});
	}
	return Response.json({ data: { overrides: await listAppClassOverrides(session.databaseConfigId) } });
}

export const GET = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("inventory.manage", POSTHandler, { requireDbConfig: true });
export const DELETE = withRouteAccess("inventory.manage", DELETEHandler, { requireDbConfig: true });
