import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { investigationEditResponse } from "@/lib/investigation/server/load";
import { withResolvedParams } from "@/lib/next/route-params";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: investigation template — PUT
// /api/investigation/detection/<event id>/edits?source=…[&app][&at]
// { field, value }: an analyst's edit to one section of a detection event's
// investigation (an empty value clears it). Detection events are worked as
// cases, so it needs the permission to manage cases, and the event's own
// read permission (checked with the event, which must be in the caller's
// environment). A provider's staff member never edits. Audited as
// investigation.edit, without the text.

type Context = { params?: { id?: string } };

async function PUTHandler(request: Request, context: Context) {
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	return investigationEditResponse("detection", request, String(context?.params?.id ?? ""), parsed.data);
}

export const PUT = withResolvedParams(withRouteAccess("cases.manage", PUTHandler, { requireDbConfig: true }));
