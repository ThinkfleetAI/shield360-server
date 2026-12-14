import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { changeMode } from "@/lib/security/email-safety/connectors/connect";
import { connectorById } from "@/lib/security/email-safety/connectors/store";
import { disconnectConnector } from "@/lib/security/email-safety/connectors/sync";
import { isConnectorMode } from "@/lib/security/email-safety/connectors/types";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — one connector of the caller's organization.
// PATCH  collector.manage: { mode } (monitor | tag | quarantine). Quarantine
//        needs the organization's opt-in (403 otherwise); a mode that changes
//        mail with Shield360's Microsoft app answers the write-consent link.
// DELETE collector.manage: disconnect — every subscription and watch is
//        stopped, credentials and mailboxes are forgotten; kept emails stay.
// Another organization's connector is a 404. Both audited.

const MANAGE = "collector.manage";
const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function PATCHHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	if (typeof params?.id !== "string" || !ID.test(params.id)) return Response.json({ err: m.ECN_INVALID("id"), field: "id" }, { status: 400, headers: NO_STORE });
	const parsed = await readJson(request);
	if (!parsed.ok) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => k !== "mode") || !isConnectorMode(body.mode)) return Response.json({ err: m.ECN_INVALID("mode"), field: "mode" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const before = await connectorById(caller.organisationId, params.id);
	const outcome = await changeMode({ organisationId: caller.organisationId, userId: caller.userId, databaseConfigId: caller.env.databaseConfigId }, params.id, body.mode);
	if (!outcome.ok) return Response.json({ err: m.ECN_REFUSED[outcome.refusal], code: outcome.refusal }, { status: outcome.refusal === "not_found" ? 404 : 403, headers: NO_STORE });
	await recordAuditEvent({ action: "email_safety.connector.mode", targetType: "email_connector", targetId: params.id, metadata: { provider: outcome.connector.provider, from: before?.mode ?? "unknown", to: body.mode } }).catch(() => undefined);
	return Response.json(outcome, { headers: NO_STORE });
}

async function DELETEHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	if (typeof params?.id !== "string" || !ID.test(params.id)) return Response.json({ err: m.ECN_INVALID("id"), field: "id" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const row = await connectorById(caller.organisationId, params.id);
	if (!row) return Response.json({ err: m.ECN_REFUSED.not_found, code: "not_found" }, { status: 404, headers: NO_STORE });
	await disconnectConnector(row);
	await recordAuditEvent({ action: "email_safety.connector.disconnect", targetType: "email_connector", targetId: params.id, metadata: { provider: row.provider } }).catch(() => undefined);
	return Response.json({ ok: true }, { headers: NO_STORE });
}

export const PATCH = withResolvedParams(withAudit(withRouteAccess(MANAGE, PATCHHandler, { organisationWide: true })));
export const DELETE = withResolvedParams(withAudit(withRouteAccess(MANAGE, DELETEHandler, { organisationWide: true })));
