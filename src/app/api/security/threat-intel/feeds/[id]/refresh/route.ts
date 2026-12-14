import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, paramOf } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { refreshFeed } from "@/lib/security/threat-intel/store";
import prisma from "@/lib/prisma";

export const dynamic = "force-dynamic";

const FEED_ID = /^[A-Za-z0-9_-]{1,64}$/;

// SHIELD: threat intel — POST fetches one feed now (SSRF-safe, size and time
// limited). 409 while another refresh of it is running. A failure answers
// with a short code; the response body and the credential are never echoed.

async function POSTHandler(request: Request, context: unknown) {
	const id = await paramOf(context, "id");
	if (!id || !FEED_ID.test(id)) return badField("id");
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const exists = await prisma.threatIntelFeed.findFirst({ where: { id, databaseConfigId: caller.env.databaseConfigId }, select: { id: true } });
	if (!exists) return notFound();
	const outcome = await refreshFeed(caller.env.databaseConfigId, id);
	if (outcome.status === "busy") return Response.json({ err: getMessage().TI_REFRESH_BUSY }, { status: 409, headers: NO_STORE });
	return Response.json(outcome, { status: outcome.status === "ok" ? 200 : 502, headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
