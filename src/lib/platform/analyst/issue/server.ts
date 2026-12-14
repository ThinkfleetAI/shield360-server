import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { checkPlatformAiAllowance } from "@/lib/billing/fair-use";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { allows } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";
import { analystAllowance } from "../budget";
import { describeAnalystModel } from "../model";
import { AnalystError, withAnalystScope, type AnalystScope } from "../scope";
import { getAnalystSettings } from "../settings";
import { allowedTools } from "./access";
import type { ModuleId } from "@/lib/modules/catalog";
import { knownApps } from "./apps";
import { parseScope, planIssue } from "./plan";
import { startTurn } from "./start";
import { addTurn, createThread, deleteThread, IssueAccessError, listThreads, setShared, threadView, type IssueCaller } from "./store";
import { ISSUE_LIMITS, isIssueId, isIssueWorkspace } from "./types";

// SHIELD: Investigate an issue — what the routes do (app/api/analyst/issues).
// Each route checks its permission first (withRouteAccess: analyst.read to
// read, analyst.manage to ask, share or delete); then the caller's
// organisation, project and environment come from their session, never from
// the request. Bodies are parsed safely (malformed JSON is a 400) and every
// field is checked. Asking is refused up front when the analyst is off, no
// model is configured, or a budget or cap is reached, so the person sees why
// at once. The tools the investigation may run are the caller's own, from
// their role (access.ts).

const callerOf = (scope: AnalystScope): IssueCaller => ({
	organisationId: scope.organisationId,
	projectId: scope.projectId,
	databaseConfigId: scope.databaseConfigId,
	userId: scope.userId,
	allows: (key: string) => allows(scope.principal.permissions, key),
});

function accessError(err: unknown): never {
	const m = getMessage();
	if (err instanceof IssueAccessError) {
		if (err.why === "not_found") throw new AnalystError(m.ISSUE_INVESTIGATION_NOT_FOUND, 404);
		if (err.why === "forbidden") throw new AnalystError(m.ISSUE_FORBIDDEN, 403);
		if (err.why === "turn_limit") throw new AnalystError(m.ISSUE_TURN_LIMIT, 409);
		throw new AnalystError(m.ISSUE_BUSY, 409);
	}
	throw err;
}

/** The modules the organisation holds, for the tools; asking needs Engineering's or Security's. */
async function heldModules(organisationId: string): Promise<(module: ModuleId) => boolean> {
	const { holdsModule } = await import("@/lib/modules/entitlements");
	const modules: ModuleId[] = ["observability", "security", "finance"];
	const held = new Set<ModuleId>();
	await Promise.all(modules.map(async (mod) => (await holdsModule(organisationId, mod).catch(() => false)) && held.add(mod)));
	if (!held.has("observability") && !held.has("security")) throw new AnalystError(getMessage().ISSUE_MODULE_REQUIRED, 403);
	return (mod) => held.has(mod);
}

/** Refused up front: the analyst off, no model, the plan allowance, today's budget or this hour's cap. */
async function ensureCanRun(scope: AnalystScope) {
	const m = getMessage();
	const settings = await getAnalystSettings(scope.organisationId);
	if (!settings.enabled) throw new AnalystError(m.ANALYST_DISABLED, 409);
	const model = await describeAnalystModel(scope.databaseConfigId);
	if (!model.configured) throw new AnalystError(m.ANALYST_NO_MODEL, 409);
	if (model.managed && (await checkPlatformAiAllowance(scope.organisationId, "analyst"))) throw new AnalystError(m.FAIR_USE_ANALYST_PAUSED, 402);
	const allowance = await analystAllowance(scope.organisationId, settings);
	if (!allowance.ok) throw new AnalystError(allowance.reason === "budget" ? m.ANALYST_BUDGET_SPENT : m.ANALYST_HOURLY_CAP_REACHED, 429);
}

function questionOf(body: Record<string, unknown> | null): string {
	const m = getMessage();
	const q = body?.question;
	if (typeof q !== "string" || !q.trim()) throw new AnalystError(m.ISSUE_QUESTION_REQUIRED, 400);
	if (q.length > ISSUE_LIMITS.questionChars) throw new AnalystError(m.ISSUE_QUESTION_TOO_LONG, 400);
	return q;
}

async function body(request: Request): Promise<{ ok: true; data: Record<string, unknown> | null } | { ok: false; response: Response }> {
	const parsed = await parseJsonBody<Record<string, unknown> | null>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed;
	const data = parsed.data;
	if (data !== null && (typeof data !== "object" || Array.isArray(data))) return { ok: false, response: Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 }) };
	return { ok: true, data };
}

/** POST /api/analyst/issues/plan — { question, tzOffsetMinutes? }: the guessed scope, to adjust. */
export async function handlePlan(request: Request): Promise<Response> {
	const parsed = await body(request);
	if (!parsed.ok) return parsed.response;
	return withAnalystScope(request, async (scope) => {
		const question = questionOf(parsed.data);
		const tz = Number(parsed.data?.tzOffsetMinutes);
		const apps = await knownApps(scope.organisationId, scope.databaseConfigId, allows(scope.principal.permissions, "observability.read"));
		return { plan: planIssue({ question, now: new Date(), knownApps: apps, tzOffsetMinutes: Number.isFinite(tz) ? tz : 0 }) };
	});
}

/** GET /api/analyst/issues — the caller's own investigations and the ones shared with them. */
export async function handleList(request: Request): Promise<Response> {
	return withAnalystScope(request, async (scope) => ({ items: await listThreads(callerOf(scope)) }));
}

/** POST /api/analyst/issues — { question, scope, workspace? }: start an investigation. */
export async function handleCreate(request: Request): Promise<Response> {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await body(request);
	if (!parsed.ok) return parsed.response;
	return withAnalystScope(
		request,
		async (scope) => {
			const m = getMessage();
			const question = questionOf(parsed.data);
			const issueScope = parseScope(parsed.data?.scope, new Date());
			if (!issueScope) throw new AnalystError(m.ISSUE_INVALID_SCOPE, 400);
			const workspace = isIssueWorkspace(parsed.data?.workspace) ? parsed.data!.workspace : null;
			await ensureCanRun(scope);
			const caller = callerOf(scope);
			const tools = allowedTools(caller.allows, await heldModules(scope.organisationId));
			const { threadId, turnId } = await createThread(caller, { question, scope: issueScope, workspace: workspace as "engineering" | "security" | null, tools });
			await recordAuditEvent({ action: "analyst.issue.ask", category: "change", targetType: "issue_investigation", targetId: threadId, metadata: { tenantId: scope.databaseConfigId, tools: tools.length } });
			await startTurn(turnId);
			return { investigation: await threadView(caller, threadId) };
		},
		202
	);
}

/** GET /api/analyst/issues/[id] — one investigation with its turns, live progress included. */
export async function handleGet(request: Request, id: string): Promise<Response> {
	if (!isIssueId(id)) return Response.json({ err: getMessage().ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(request, async (scope) => ({ investigation: await threadView(callerOf(scope), id).catch(accessError) }));
}

/** POST /api/analyst/issues/[id]/turns — { question, scope? }: a follow-up in the same thread. */
export async function handleFollowUp(request: Request, id: string): Promise<Response> {
	if (!isIssueId(id)) return Response.json({ err: getMessage().ANALYST_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await body(request);
	if (!parsed.ok) return parsed.response;
	return withAnalystScope(
		request,
		async (scope) => {
			const question = questionOf(parsed.data);
			const raw = parsed.data?.scope;
			const issueScope = raw === undefined || raw === null ? null : parseScope(raw, new Date());
			if (raw !== undefined && raw !== null && !issueScope) throw new AnalystError(getMessage().ISSUE_INVALID_SCOPE, 400);
			await ensureCanRun(scope);
			const caller = callerOf(scope);
			const { turnId } = await addTurn(caller, id, question, issueScope, allowedTools(caller.allows, await heldModules(scope.organisationId))).catch(accessError);
			await recordAuditEvent({ action: "analyst.issue.follow_up", category: "change", targetType: "issue_investigation", targetId: id, metadata: { tenantId: scope.databaseConfigId } });
			await startTurn(turnId);
			return { investigation: await threadView(caller, id) };
		},
		202
	);
}

/** PATCH /api/analyst/issues/[id] — { shared }: share with the project, or stop sharing. */
export async function handleShare(request: Request, id: string): Promise<Response> {
	if (!isIssueId(id)) return Response.json({ err: getMessage().ANALYST_INVALID_ID }, { status: 400 });
	const parsed = await body(request);
	if (!parsed.ok) return parsed.response;
	const shared = parsed.data?.shared;
	if (typeof shared !== "boolean") return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		const caller = callerOf(scope);
		await setShared(caller, id, shared).catch(accessError);
		await recordAuditEvent({ action: shared ? "analyst.issue.share" : "analyst.issue.unshare", category: "change", targetType: "issue_investigation", targetId: id, metadata: { tenantId: scope.databaseConfigId } });
		return { investigation: await threadView(caller, id) };
	});
}

/** DELETE /api/analyst/issues/[id] — the caller's own investigation. */
export async function handleDelete(request: Request, id: string): Promise<Response> {
	if (!isIssueId(id)) return Response.json({ err: getMessage().ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		await deleteThread(callerOf(scope), id).catch(accessError);
		await recordAuditEvent({ action: "analyst.issue.delete", category: "change", targetType: "issue_investigation", targetId: id, metadata: { tenantId: scope.databaseConfigId } });
		return { deleted: true };
	});
}
