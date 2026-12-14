import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { investigationEditResponse } from "@/lib/investigation/server/load";
import { withResolvedParams } from "@/lib/next/route-params";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: investigation template — PUT /api/investigation/managed_finding/<id>/edits
// { field, value }: an analyst's edit to one section of the record's
// investigation (an empty value clears it). Needs the record type's own
// manage permission; a provider's staff member never edits. Audited as
// investigation.edit, without the text.

type Context = { params?: { id?: string } };

async function PUTHandler(request: Request, context: Context) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	return investigationEditResponse("managed_finding", request, String(context?.params?.id ?? ""), parsed.data);
}

export const PUT = withResolvedParams(withRouteAccess("managed_findings.manage", PUTHandler, { organisationWide: true }));
