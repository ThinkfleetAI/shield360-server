import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readFilingProfile } from "@/lib/platform/governance/ais-program";
import { parseFilingProfile } from "@/lib/platform/governance/ais-program/input";
import { saveFilingProfile } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, AIS_READ_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, viewerOf } from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — the organisation's NAIC filing profile, the
// header every exhibit export carries.
//
// GET /api/governance/ais-program/filing-profile   { profile | null }
// PUT /api/governance/ais-program/filing-profile   any of { companyLegalName, groupName, naicCompanyCode,
//     naicGroupCode, contactName, contactTitle, contactEmail, contactPhone }
//
// Changing it needs Maintain the Statement of Applicability, from the
// organisation role. The audit record names the fields changed, not their values.

async function GETHandler(request: Request) {
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("filing profile read", async () => Response.json({ data: { profile: await readFilingProfile(viewer.organisationId) } }, { headers: NO_STORE }));
}

async function PUTHandler(request: Request) {
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseFilingProfile(body);
	if (invalid || !input) return badRequest(invalid || getMessage().MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("filing profile save", async () => {
		const profile = await saveFilingProfile(viewer.organisationId, input, actorOf(viewer));
		return Response.json({ data: { profile, changed: Object.keys(input) } }, { headers: NO_STORE });
	});
}

export const GET = withRouteAccess(AIS_READ_ACCESS, GETHandler, ROUTE_OPTIONS);
export const PUT = withAudit(withRouteAccess(AIS_MANAGE_ACCESS, PUTHandler, ROUTE_OPTIONS));
