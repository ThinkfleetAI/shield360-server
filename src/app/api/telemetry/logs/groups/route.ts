import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { parseGroupField } from "@/lib/platform/triage/model";
import { readLogGroups } from "@/lib/platform/triage/read";
import { parseModeRequest } from "@/lib/platform/triage/request";

// SHIELD: log groups — POST { …the list's body, field: { scope, key } }. The
// field's commonest values under the list's filters, with counts, from a
// bounded sample (lib/platform/triage/read.ts). Malformed input is a 400.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseModeRequest(request);
	if (!parsed.ok) return parsed.response;
	const field = parseGroupField(parsed.body.field, "logs");
	if (!field) return Response.json({ err: m.LOG_GROUPS_INVALID_FIELD }, { status: 400 });
	return Response.json(await readLogGroups("logs", parsed.params, field));
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
