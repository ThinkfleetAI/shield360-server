import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { policyErrorResponse, policyScope, readPolicyJson } from "@/lib/platform/sequence-policies/scope";
import { getViolationsReport, parseViolationFilters } from "@/lib/platform/sequence-policies/violations";
import { timeZoneOf } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/sequence-policies/violations — the violations of the
// caller's current config in a window, with filters. The tenant comes from the
// caller's current project and environment, never from the body.

async function POSTHandler(request: Request) {
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	let tenantId: string;
	try {
		tenantId = (await policyScope(request)).databaseConfigId;
	} catch (err) {
		return policyErrorResponse(err);
	}
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await getViolationsReport(tenantId, window, parseViolationFilters(body), timeZoneOf(body)) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog("policies.violations.read", withRouteAccess("policies.read", POSTHandler), reportScope);
