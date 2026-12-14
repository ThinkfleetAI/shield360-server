import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { allowedFeedCategories, getViolationFeed, getViolationFeedPage, parseFeedInput } from "@/lib/platform/compliance/violations-feed";
import { policyErrorResponse, policyScope, readPolicyJson } from "@/lib/platform/sequence-policies/scope";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { timeZoneOf } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// SHIELD: unified violations — POST /api/compliance/violations.
//
// Every enforcement outcome of the caller's current project environment in a
// window: sensitive data and AI-tool decisions, sequence-policy violations and
// prompt-injection detections, merged and paged. The tenant comes from the
// caller's current project and environment (checked against their
// organisation), never from the body. The route needs the Violations tab's
// permission (policies.read); each other category also needs the permission
// its own page needs, and a caller without it gets none of its rows.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [bad, body] = await readPolicyJson(request);
	if (bad) return bad;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [inputErr, input] = parseFeedInput(body);
	if (inputErr || !input) return Response.json({ err: inputErr || m.MALFORMED_INPUTS }, { status: 400 });
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	let tenantId: string;
	try {
		tenantId = (await policyScope(request)).databaseConfigId;
	} catch (err) {
		return policyErrorResponse(err);
	}
	const principal = await currentPrincipal(request);
	const allowed = allowedFeedCategories(principal?.permissions || []);
	try {
		const data = input.cursor
			? await getViolationFeedPage(tenantId, window, input, allowed)
			: await getViolationFeed(tenantId, window, input, allowed, timeZoneOf(body));
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog("compliance.violations.read", withRouteAccess("policies.read", POSTHandler), reportScope);
