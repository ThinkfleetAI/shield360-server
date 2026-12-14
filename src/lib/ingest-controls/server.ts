import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { CAP_ID, parseCapInput, parseLabelRuleInput } from "@/lib/ingest-controls/model";
import { IngestControlError, createCap, createLabelRule, deleteCap, deleteLabelRule, listCaps, listLabelRules, type IngestScope } from "@/lib/ingest-controls/store";
import { buildUsageMeter, monthStart, type UsageRow } from "@/lib/ingest-controls/usage";
import { boundedHours, cardinalityView, clearCardinalityCache, metricLabels, tenantReader } from "@/lib/ingest-controls/cardinality";

// SHIELD: ingest caps — the HTTP side of Engineering → Usage & ingest: the
// usage meter, caps, label rules and the cardinality view, all under
// /api/telemetry/ingest.
//
// Each route's wrapper checks the permission first: observability.read to
// read, spam_filters.manage to change a cap or a label rule (the same key as
// the spam filters that also drop telemetry before it is stored). Then every
// request is placed in the caller's own environment (the session's database
// config in a project of their organization; a cap of another environment
// reads as not found), must hold the Engineering workspace, and a body must
// be JSON (400) that passes model.ts's checks (400). A change to the bundled
// collector's environment is pushed to the collector (best effort).

const NO_STORE = { "Cache-Control": "private, no-store" };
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
	if (err instanceof HttpError || err instanceof IngestControlError) return json({ err: err.message }, err.status);
	const status = (err as { status?: unknown })?.status;
	if (err instanceof Error && typeof status === "number" && status >= 400 && status < 500) return json({ err: err.message }, status);
	consoleLog(`Ingest controls request failed: ${err instanceof Error ? err.name : "error"}`);
	return json({ err: getMessage().INGEST_FAILED }, 500);
}

async function scopeOf(request: Request): Promise<IngestScope> {
	const m = getMessage();
	const [{ savedViewScope }, { currentPrincipal }, { holdsWorkspace }] = await Promise.all([
		import("@/lib/platform/saved-views/scope"),
		import("@/lib/rbac/permissions"),
		import("@/lib/query-dashboards/server"),
	]);
	const scope = await savedViewScope(request);
	const principal = await currentPrincipal(request);
	if (!principal || !(await holdsWorkspace(principal, "engineering"))) throw new HttpError(m.INGEST_WORKSPACE_REFUSED, 403);
	return scope;
}

async function bodyOf(request: Request): Promise<unknown> {
	const text = await request.text().catch(() => "");
	if (text.length > 16 * 1024) throw new HttpError(getMessage().INGEST_INVALID_JSON, 413);
	try {
		return JSON.parse(text);
	} catch {
		throw new HttpError(getMessage().INGEST_INVALID_JSON, 400);
	}
}

function checkId(id: unknown): string {
	if (typeof id !== "string" || !CAP_ID.test(id)) throw new HttpError(getMessage().INGEST_NOT_FOUND, 400);
	return id;
}

async function syncCollector(databaseConfigId: string) {
	try {
		const { syncCollectorPipeline } = await import("@/lib/platform/ingest/sync");
		await syncCollectorPipeline(databaseConfigId);
	} catch {
		// The ingest pipeline page reports collector state; a push failure never fails the save.
	}
}

/** GET /api/telemetry/ingest/usage — the month's meter. */
export async function handleUsage(request: Request, now = new Date()): Promise<Response> {
	try {
		const scope = await scopeOf(request);
		const [{ default: prisma }, { telemetryAllowances }] = await Promise.all([import("@/lib/prisma"), import("@/lib/billing/fair-use")]);
		const rows = await prisma.ingestUsageDay.findMany({
			where: { databaseConfigId: scope.databaseConfigId, day: { gte: monthStart(now) } },
			select: { day: true, signal: true, service: true, received: true, kept: true, capped: true, sampled: true, labelsDropped: true, bytes: true, cappedCeiling: true },
			// 31 days × 3 signals × (services per day + other).
			take: 31 * 3 * 201,
		});
		const usage: UsageRow[] = rows.map((r) => ({
			day: r.day.toISOString().slice(0, 10),
			signal: r.signal,
			service: r.service,
			received: Number(r.received),
			kept: Number(r.kept),
			capped: Number(r.capped),
			sampled: Number(r.sampled),
			labelsDropped: Number(r.labelsDropped),
			bytes: Number(r.bytes),
			cappedCeiling: Number(r.cappedCeiling ?? 0),
		}));
		const allowances = await telemetryAllowances(scope.organisationId);
		return json({ data: buildUsageMeter(usage, now, allowances) });
	} catch (err) {
		return errorResponse(err);
	}
}

/** GET /api/telemetry/ingest/caps — caps and label rules. */
export async function handleListControls(request: Request): Promise<Response> {
	try {
		const scope = await scopeOf(request);
		const [caps, labels] = await Promise.all([listCaps(scope.databaseConfigId), listLabelRules(scope.databaseConfigId)]);
		return json({ data: { caps, labels } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/telemetry/ingest/caps */
export async function handleCreateCap(request: Request): Promise<Response> {
	try {
		const body = await bodyOf(request);
		const [err, input] = parseCapInput(body);
		if (err || !input) throw new HttpError(err || getMessage().INGEST_CAP_INVALID, 400);
		const scope = await scopeOf(request);
		const created = await createCap(scope, input);
		await syncCollector(scope.databaseConfigId);
		return json({ data: created }, 201);
	} catch (err) {
		return errorResponse(err);
	}
}

/** PUT /api/telemetry/ingest/caps/{id} */
export async function handleUpdateCap(request: Request, rawId: unknown): Promise<Response> {
	try {
		const id = checkId(rawId);
		const body = await bodyOf(request);
		const [err, input] = parseCapInput(body);
		if (err || !input) throw new HttpError(err || getMessage().INGEST_CAP_INVALID, 400);
		const scope = await scopeOf(request);
		const { updateCap } = await import("@/lib/ingest-controls/store");
		if (!(await updateCap(scope, id, input))) throw new HttpError(getMessage().INGEST_NOT_FOUND, 404);
		await syncCollector(scope.databaseConfigId);
		return json({ data: { id } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** DELETE /api/telemetry/ingest/caps/{id} */
export async function handleDeleteCap(request: Request, rawId: unknown): Promise<Response> {
	try {
		const id = checkId(rawId);
		const scope = await scopeOf(request);
		if (!(await deleteCap(scope, id))) throw new HttpError(getMessage().INGEST_NOT_FOUND, 404);
		await syncCollector(scope.databaseConfigId);
		return json({ data: { id } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/telemetry/ingest/labels — a label rule ("drop this label"). */
export async function handleCreateLabelRule(request: Request): Promise<Response> {
	try {
		const body = await bodyOf(request);
		const [err, input] = parseLabelRuleInput(body);
		if (err || !input) throw new HttpError(err || getMessage().INGEST_LABEL_INVALID, 400);
		const scope = await scopeOf(request);
		const created = await createLabelRule(scope, input);
		clearCardinalityCache(scope.databaseConfigId);
		await syncCollector(scope.databaseConfigId);
		return json({ data: created }, 201);
	} catch (err) {
		return errorResponse(err);
	}
}

/** DELETE /api/telemetry/ingest/labels/{id} */
export async function handleDeleteLabelRule(request: Request, rawId: unknown): Promise<Response> {
	try {
		const id = checkId(rawId);
		const scope = await scopeOf(request);
		if (!(await deleteLabelRule(scope, id))) throw new HttpError(getMessage().INGEST_NOT_FOUND, 404);
		clearCardinalityCache(scope.databaseConfigId);
		await syncCollector(scope.databaseConfigId);
		return json({ data: { id } });
	} catch (err) {
		return errorResponse(err);
	}
}

const METRIC = /^[A-Za-z0-9_.:/-]{1,256}$/;

/** GET /api/telemetry/ingest/cardinality?hours=1[&metric=] */
export async function handleCardinality(request: Request): Promise<Response> {
	try {
		const scope = await scopeOf(request);
		const params = new URL(request.url).searchParams;
		const hours = boundedHours(params.get("hours") ?? 1);
		const metric = params.get("metric");
		if (metric !== null) {
			if (!METRIC.test(metric)) throw new HttpError(getMessage().INGEST_LABEL_METRIC, 400);
			const detail = await metricLabels(tenantReader(scope.databaseConfigId), metric, hours);
			return json({ data: { metric, hours, ...detail } });
		}
		const rules = await listLabelRules(scope.databaseConfigId);
		const dropped = new Set(rules.map((r) => `${r.signal}|${r.metric}|${r.label}`));
		return json({ data: await cardinalityView(scope.databaseConfigId, hours, dropped) });
	} catch (err) {
		return errorResponse(err);
	}
}
