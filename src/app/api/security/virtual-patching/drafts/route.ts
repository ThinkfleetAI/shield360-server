import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { checkChange } from "@/lib/platform/change-control/settings";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { createDraft, deleteDraft, listDrafts } from "@/lib/security/patch-feed/draft-store";
import { isDraftId, parseDraftRequest } from "@/lib/security/patch-feed/org-draft";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

// SHIELD: virtual patching — drafted patches for the current environment
// (lib/security/patch-feed/draft-store.ts).
//
// GET    ?advisory=<id>   the environment's drafts (that advisory's), newest first;
//                         the same read permission as the Known CVEs list
// POST   { advisory, poc? }  drafts a patch for an open advisory of the
//                         environment with no virtual patch; policies.manage
//                         as Protect, rate limited per organization; the
//                         advisory text is our own record, the PoC is
//                         redacted and never stored
// DELETE ?id=<draft id>   deletes a draft (an approved one is withdrawn);
//                         policies.manage and the change freeze/comment check
//
// The environment is always the caller's current one (policyScope); a draft
// of another environment is not found. Malformed JSON and bad fields are 400.

const NO_STORE = { "Cache-Control": "private, no-store" };
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const DRAFTS_PER_HOUR = () => Number(process.env.SHIELD360_KCVE_DRAFTS_PER_HOUR) || 10;

async function scopeOf(request: Request) {
	try {
		return { scope: await policyScope(request), response: null };
	} catch (err) {
		if (err instanceof PolicyError) return { scope: null, response: Response.json({ err: err.message }, { status: err.status, headers: NO_STORE }) };
		throw err;
	}
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const advisory = new URL(request.url).searchParams.get("advisory");
	if (advisory !== null && !ADVISORY_ID.test(advisory)) return Response.json({ err: m.KCVE_DRAFT_INPUT_ERRORS.advisory, field: "advisory" }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	try {
		return Response.json({ data: { drafts: await listDrafts(scope.databaseConfigId, advisory ?? undefined), canManage: scope.canManage, canManageEdge: scope.canManageEdge && scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Known CVEs drafts read failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_DRAFT_READ_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseDraftRequest(parsed.data);
	if (!input.ok) return Response.json({ err: m.KCVE_DRAFT_INPUT_ERRORS[input.error], field: input.error }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });

	// Each draft is a model call: bounded per organization, whichever project or person asks.
	const limit = await getLimiter().consume(`kcve:draft:${scope.organisationId}`, DRAFTS_PER_HOUR(), 3_600_000);
	if (!limit.allowed) {
		return Response.json({ err: m.KCVE_DRAFT_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	}
	try {
		const outcome = await createDraft({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null }, input.input);
		switch (outcome.kind) {
			case "not_affected":
				return Response.json({ err: m.KCVE_NOT_AFFECTED }, { status: 404, headers: NO_STORE });
			case "not_draftable":
			case "too_many":
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS[outcome.kind], code: outcome.kind }, { status: 409, headers: NO_STORE });
			case "refused":
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS[outcome.reason], code: outcome.reason }, { status: outcome.reason === "plan_allowance" ? 402 : 409, headers: NO_STORE });
			case "model_failed":
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS.model_failed, code: "model_failed" }, { status: 502, headers: NO_STORE });
			case "done":
				return Response.json({ data: outcome.draft }, { status: 201, headers: NO_STORE });
		}
	} catch (err) {
		consoleLog(`Known CVEs draft failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_DRAFT_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function DELETEHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const id = new URL(request.url).searchParams.get("id");
	if (!isDraftId(id)) return Response.json({ err: m.KCVE_DRAFT_INPUT_ERRORS.id, field: "id" }, { status: 400, headers: NO_STORE });
	const { scope, response } = await scopeOf(request);
	if (!scope) return response;
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	// Deleting an approved draft withdraws a protection: the freeze and comment rules apply.
	const [stopped] = await checkChange(scope.organisationId, scope.userId, request.headers.get("x-change-comment") ?? undefined);
	if (stopped) return stopped;
	try {
		const outcome = await deleteDraft({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null }, id);
		if (outcome.kind === "not_found") return Response.json({ err: m.KCVE_DRAFT_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: { id, withdrawn: outcome.withdrawn } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Known CVEs draft delete failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_DRAFT_DECIDE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
export const DELETE = withLicensedChange(withRouteAccess("policies.manage", DELETEHandler, { requireDbConfig: true }));
