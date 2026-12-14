import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { MIGRATION_MAX_BYTES } from "@/lib/migration/types";
import { MigrationInputError, parseExport, planExport, rawMonitors } from "@/lib/migration/document";
import { renderCollectorConfig } from "@/lib/migration/collector-config";
import { MigrationAiError, parseAiItems, translateWithAi } from "@/lib/migration/ai";
import { DatadogPullError, parsePullBody, pullFromDatadog } from "@/lib/migration/datadog-pull";
import { applyAiTranslations, importPlan, parseAiTranslations, parseSelection } from "@/lib/migration/import";

// SHIELD: migration — the HTTP side of the Datadog and Grafana migration tool,
// one set of routes under /api/telemetry/migration, owned by Engineering.
//
// Each route's wrapper checks the permission first (dashboard.read to
// preview or pull, dashboard.create to import or ask the AI). Then:
//   1. the body is read as text up to the upload limit (413 above it) and
//      parsed as JSON (400 when it is not), and the export inside it is
//      parsed and checked by document.ts;
//   2. the caller must hold the Engineering workspace (403);
//   3. everything is read and written in the caller's own environment (the
//      session's database config, in a project of their organization);
//   4. rules and SLOs need alerts.manage too (the import lists them as
//      refused otherwise).
// Datadog keys sent to the pull route are used for that request and dropped:
// they are never logged, stored, audited or returned.

const NO_STORE = { "Cache-Control": "private, no-store" };
/** The export plus the selection and AI translations around it. */
const MAX_BODY = MIGRATION_MAX_BYTES + 512 * 1024;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

class HttpError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

function errorResponse(err: unknown): Response {
	if (err instanceof HttpError || err instanceof MigrationInputError || err instanceof MigrationAiError || err instanceof DatadogPullError) return json({ err: err.message }, err.status);
	const status = (err as { status?: unknown })?.status;
	if (err instanceof Error && typeof status === "number" && status >= 400 && status < 500) return json({ err: err.message }, status);
	consoleLog(`Migration request failed: ${err instanceof Error ? err.name : "error"}`);
	return json({ err: getMessage().MIG_FAILED }, 500);
}

/** The JSON body, read up to MAX_BODY bytes. */
export async function readBody(request: Request, max = MAX_BODY): Promise<Record<string, unknown>> {
	const m = getMessage();
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > max) throw new HttpError(m.MIG_INPUT_TOO_LARGE(MIGRATION_MAX_BYTES / 1024 / 1024), 413);
	let text: string;
	try {
		text = await request.text();
	} catch {
		throw new HttpError(m.MIG_INPUT_NOT_JSON, 400);
	}
	if (text.length > max) throw new HttpError(m.MIG_INPUT_TOO_LARGE(MIGRATION_MAX_BYTES / 1024 / 1024), 413);
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw new HttpError(m.MIG_INPUT_NOT_JSON, 400);
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(m.MIG_INPUT_SHAPE, 400);
	return body as Record<string, unknown>;
}

type Principal = Record<string, unknown> & { permissions: Iterable<string>; organisationId?: string | null };

/** Who is asking: signed in, in an organization, holding Engineering. */
async function engineeringCaller(request: Request): Promise<Principal> {
	const m = getMessage();
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = (await currentPrincipal(request)) as Principal | null;
	if (!principal) throw new HttpError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new HttpError(m.NO_ORGANISATION_SELECTED, 403);
	const { holdsWorkspace } = await import("@/lib/query-dashboards/server");
	if (!(await holdsWorkspace(principal, "engineering"))) throw new HttpError(m.MIG_WORKSPACE_REFUSED, 403);
	return principal;
}

async function deploymentUrl(request: Request): Promise<string> {
	const { appBaseUrl } = await import("@/lib/alerts/channels/format");
	return appBaseUrl() ?? new URL(request.url).origin;
}

/** POST /api/telemetry/migration/preview — { document }: the plan and the collector config. */
export async function handlePreview(request: Request): Promise<Response> {
	try {
		const body = await readBody(request);
		await engineeringCaller(request);
		const plan = planExport(parseExport(body.document));
		return json({ data: { plan, collectorConfig: renderCollectorConfig({ detected: plan.detected, endpoint: await deploymentUrl(request) }) } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/telemetry/migration/datadog — { site, apiKey, appKey, dashboards?, monitors?, slos? }: read from the account, then the same as a preview. */
export async function handlePull(request: Request, fetchImpl: typeof fetch = fetch): Promise<Response> {
	try {
		const body = await readBody(request, 64 * 1024);
		const input = parsePullBody(body);
		await engineeringCaller(request);
		const pulled = await pullFromDatadog(input, fetchImpl);
		const document = JSON.stringify(pulled);
		const plan = planExport(parseExport(document));
		return json({ data: { document, plan, collectorConfig: renderCollectorConfig({ detected: plan.detected, endpoint: await deploymentUrl(request) }) } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/telemetry/migration/ai — { items: [{ id, dialect, text }] }: the AI's translations, each validated. */
export async function handleAi(request: Request): Promise<Response> {
	try {
		const body = await readBody(request, 128 * 1024);
		const items = parseAiItems(body);
		await engineeringCaller(request);
		const { savedViewScope } = await import("@/lib/platform/saved-views/scope");
		const scope = await savedViewScope(request);
		const outcome = await translateWithAi(scope, items);
		if (outcome.status !== "ok") return json({ err: outcome.reason, code: outcome.status }, outcome.status === "refused" ? 409 : 503);
		return json({ data: { results: outcome.results } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/telemetry/migration/import — { document, selection, aiTranslations }: saves the selected items. */
export async function handleImport(request: Request): Promise<Response> {
	try {
		const body = await readBody(request);
		const doc = parseExport(body.document);
		const selection = parseSelection(body.selection);
		const ai = parseAiTranslations(body.aiTranslations);
		const principal = await engineeringCaller(request);
		const [{ savedViewScope }, { alertScope }, { createQueryDashboard }, { createRule }, { createSlo }, { allows }] = await Promise.all([
			import("@/lib/platform/saved-views/scope"),
			import("@/lib/alerts/scope"),
			import("@/lib/query-dashboards/store"),
			import("@/lib/alerts/service"),
			import("@/lib/slo/store"),
			import("@/lib/rbac/permissions"),
		]);
		const viewScope = await savedViewScope(request);
		const canManageAlerts = allows(principal.permissions, "alerts.manage");
		const alerts = canManageAlerts && (selection.monitors.length || selection.slos.length) ? await alertScope(request) : null;
		const plan = applyAiTranslations(planExport(doc), ai, rawMonitors(doc));
		const result = await importPlan(plan, selection, {
			canManageAlerts,
			createDashboard: (input) => createQueryDashboard(viewScope, "engineering", input),
			createRule: (rule) => createRule(alerts!, rule),
			createSlo: (slo) => createSlo(alerts!, slo),
		});
		return json({ data: result }, 201);
	} catch (err) {
		return errorResponse(err);
	}
}
