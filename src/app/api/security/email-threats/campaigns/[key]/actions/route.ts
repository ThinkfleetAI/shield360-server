import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { actOnCampaign } from "@/lib/security/email-safety/connectors/actions";
import { isCampaignAction } from "@/lib/security/email-safety/connectors/types";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — POST { action } on one campaign (the key the
// Email safety screen shows) in the caller's current environment:
//   quarantine   every connector-found email in it from the last 30 days
//                (bounded), with the organization's opt-in (403 otherwise);
//   release      the same, back to the inbox;
//   block_domain its sender domains join the organization's blocked list —
//                connectors quarantine (or tag) new mail from them on
//                arrival. Freemail and the organization's own domains are
//                never blocked. Undone by removing them in Settings.
// collector.manage, organization-wide; audited with counts and domains.

const KEY = /^[a-f0-9]{6,32}$/;
const STATUS: Record<string, number> = { not_found: 404, quarantine_not_allowed: 403, no_domain: 409 };

async function POSTHandler(request: Request, { params }: { params: { key: string } }) {
	const m = getMessage();
	if (typeof params?.key !== "string" || !KEY.test(params.key)) return Response.json({ err: m.ECN_INVALID("campaign"), field: "campaign" }, { status: 400, headers: NO_STORE });
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "action") || !isCampaignAction(body.action)) return Response.json({ err: m.ECN_INVALID("action"), field: "action" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const result = await actOnCampaign({ organisationId: caller.organisationId, databaseConfigId: caller.env.databaseConfigId, userId: caller.userId }, params.key, body.action);
	if (!result.ok) return Response.json({ err: m.ECN_ACTION_REFUSED[result.refusal], code: result.refusal }, { status: STATUS[result.refusal] ?? 409, headers: NO_STORE });
	await recordAuditEvent({ action: `email_safety.campaign.${body.action}`, targetType: "email_campaign", targetId: params.key, metadata: { done: result.done, failed: result.failed, skipped: result.skipped, domains: result.domains.join(",") || "none" } }).catch(() => undefined);
	return Response.json(result, { headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { organisationWide: true })));
