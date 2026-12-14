import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { MAX_COMPILED_BYTES, parseCompiledRequest } from "@/lib/security/patch-feed/compiled-candidate";
import { createCompiledDraft } from "@/lib/security/patch-feed/draft-store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// SHIELD: virtual patching — an Edge pack compiled from a public nuclei
// exploit template (cli/cmd/shield360-nucleicompile), added as a draft of the
// current environment (lib/security/patch-feed/compiled-candidate.ts,
// draft-store.ts createCompiledDraft).
//
// POST { advisory, pack }  policies.manage, as drafting; rate limited per
//                          organization; the body is read as text first and
//                          refused (400) when it is too large or not JSON.
//                          The pack must pass the feed's validation, report
//                          only and be for the advisory's CVE; it is
//                          re-numbered, tested in Coraza on this server and
//                          stored as a draft (201). 422: it failed a check
//                          (nothing stored). 503: this server cannot run the
//                          Coraza pack tests (nothing stored).
//
// Approval, rejection and withdrawal are the drafts' own routes.

const NO_STORE = { "Cache-Control": "private, no-store" };
const COMPILED_PER_HOUR = () => Number(process.env.SHIELD360_KCVE_COMPILED_PER_HOUR) || 30;

async function POSTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	// Bounded before parsing: a compiled pack is small.
	let text: string;
	try {
		text = await request.text();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	if (text.length > MAX_COMPILED_BYTES + 1024) return Response.json({ err: m.KCVE_COMPILED_INPUT_ERRORS.pack, field: "pack" }, { status: 400, headers: NO_STORE });
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const input = parseCompiledRequest(raw);
	if (!input.ok) return Response.json({ err: m.KCVE_COMPILED_INPUT_ERRORS[input.error], field: input.error }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });

	const limit = await getLimiter().consume(`kcve:compiled:${scope.organisationId}`, COMPILED_PER_HOUR(), 3_600_000);
	if (!limit.allowed) {
		return Response.json({ err: m.KCVE_COMPILED_RATE_LIMITED }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	}
	try {
		const outcome = await createCompiledDraft({ organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId, projectId: scope.projectId, userId: scope.userId || null }, input.input);
		switch (outcome.kind) {
			case "not_affected":
				return Response.json({ err: m.KCVE_NOT_AFFECTED }, { status: 404, headers: NO_STORE });
			case "not_draftable":
			case "too_many":
				return Response.json({ err: m.KCVE_DRAFT_REFUSALS[outcome.kind], code: outcome.kind }, { status: 409, headers: NO_STORE });
			case "invalid":
				return Response.json({ err: m.KCVE_COMPILED_INVALID(outcome.error), code: "invalid", reason: outcome.error }, { status: 422, headers: NO_STORE });
			case "validator_unavailable":
				return Response.json({ err: m.KCVE_COMPILED_VALIDATOR_UNAVAILABLE, code: outcome.kind }, { status: 503, headers: NO_STORE });
			case "done":
				return Response.json({ data: outcome.draft }, { status: 201, headers: NO_STORE });
		}
	} catch (err) {
		consoleLog(`Known CVEs compiled pack failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_COMPILED_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
