import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { actOnThreat } from "@/lib/security/email-safety/connectors/actions";
import { isThreatAction } from "@/lib/security/email-safety/connectors/types";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — POST { action } on one kept email of the
// caller's current environment: quarantine | release | tag | mark_safe.
// collector.manage, organization-wide; quarantine also needs the
// organization's opt-in (403). The connector that found it carries it out
// in the mailbox; an add-in record can only be marked safe (409 otherwise).
// Every action is reversible and audited. Another environment's email is a 404.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const STATUS: Record<string, number> = { not_found: 404, quarantine_not_allowed: 403, write_missing: 409, not_connector: 409, connector_gone: 409, provider_failed: 502, no_domain: 409 };

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	if (typeof params?.id !== "string" || !ID.test(params.id)) return Response.json({ err: m.ECN_INVALID("id"), field: "id" }, { status: 400, headers: NO_STORE });
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "action") || !isThreatAction(body.action)) return Response.json({ err: m.ECN_INVALID("action"), field: "action" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const result = await actOnThreat({ organisationId: caller.organisationId, databaseConfigId: caller.env.databaseConfigId, userId: caller.userId }, params.id, body.action);
	if (!result.ok) return Response.json({ err: m.ECN_ACTION_REFUSED[result.refusal], code: result.refusal }, { status: STATUS[result.refusal] ?? 409, headers: NO_STORE });
	await recordAuditEvent({ action: `email_safety.threat.${body.action}`, targetType: "email_threat", targetId: params.id, metadata: { status: result.status, connectorAction: result.connectorAction ?? "none" } }).catch(() => undefined);
	return Response.json(result, { headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { organisationWide: true })));
