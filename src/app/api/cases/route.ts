import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { allowedFeedCategories } from "@/lib/platform/compliance/violations-feed";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseCaseCreate, parseCaseFilters } from "@/lib/platform/cases/input";
import { createCases, listCases, summariseCases } from "@/lib/platform/cases/records";
import { auditCase, caseFlags, failed } from "@/lib/platform/cases/routes";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: security cases.
//
// GET  /api/cases?status=&severity=&assignee=me|none|<user id>&breached=1
//   The environment's cases, newest first, with counts over all of them and
//   which forms the caller may use. Who each case is about is a pseudonym.
// POST /api/cases
//   { title?, description?, severity?, assigneeUserId?, slaDueAt?,
//     group?: "single" | "per_subject", evidence?: [{ kind, ref, occurredAt?,
//     facts?, subject? }] } — open a case, or (bulk triage from the
//   violations feed) one case per person the evidence is about. A story or a
//   detection is read from its own store in this environment.
//
// Both act on the caller's own database config; a config id in the request
// is ignored. Signed-in users only.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseCaseFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [cases, all, flags] = await Promise.all([listCases(session.databaseConfigId, filters, session.userId), listCases(session.databaseConfigId, {}, session.userId), caseFlags(request)]);
		return Response.json({ data: { cases, summary: summariseCases(all), ...flags } });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseCaseCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		// Evidence is read back from the feed only in the categories this caller may see.
		const principal = await currentPrincipal(request);
		const [refusal, cases] = await createCases(session.databaseConfigId, input, session.userId, { feedCategories: allowedFeedCategories(principal?.permissions ?? []) });
		if (refusal) return Response.json({ err: refusal.err }, { status: refusal.status });
		for (const c of cases) {
			await auditCase("cases.create", "security_case", c.id, {
				tenantId: session.databaseConfigId,
				source: c.source,
				severity: c.severity,
				evidence: c.evidenceCount,
				assigned: !!c.assigneeUserId,
				slaDueAt: c.slaDueAt,
				bulk: cases.length > 1,
			});
		}
		return Response.json({ data: { cases } }, { status: 201 });
	} catch (err) {
		await auditCase("cases.create", "security_case", undefined, { tenantId: session.databaseConfigId, outcome: "error" });
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withRouteAccess("cases.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true });
