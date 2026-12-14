import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseSamplingPolicy } from "@/lib/platform/cases/input";
import { createPolicy, listPolicies } from "@/lib/platform/cases/review";
import { auditCase, caseFlags, failed } from "@/lib/platform/cases/routes";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: review sampling policies.
//
// GET  /api/cases/review/policies — the environment's policies, and whether
//   it stores content (so the screen can say reviews will be of metadata).
// POST /api/cases/review/policies — { name, source, ratePerTenThousand,
//   maxPerRun, slaHours, filters, enabled } adds one.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [policies, content, flags] = await Promise.all([listPolicies(session.databaseConfigId), contentPolicyFor(session.databaseConfigId), caseFlags(request)]);
		return Response.json({ data: { policies, storesContent: !content.fallback && !!content.settings.storeContent, ...flags } });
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
	const [parseErr, input] = parseSamplingPolicy(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const [refusal, policy] = await createPolicy(session.databaseConfigId, input, session.userId);
		if (refusal || !policy) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		await auditCase("cases.sampling.create", "review_sampling_policy", policy.id, {
			tenantId: session.databaseConfigId,
			source: policy.source,
			rate: policy.ratePerTenThousand,
			maxPerRun: policy.maxPerRun,
			slaHours: policy.slaHours,
			enabled: policy.enabled,
		});
		return Response.json({ data: { policy } }, { status: 201 });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withRouteAccess("cases.review", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("cases.configure", POSTHandler, { requireDbConfig: true });
