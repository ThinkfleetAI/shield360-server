import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { connectorById, toView } from "@/lib/security/email-safety/connectors/store";
import { syncConnector } from "@/lib/security/email-safety/connectors/sync";

export const dynamic = "force-dynamic";

// SHIELD: email connectors — POST "Check and sync now" (collector.manage):
// checks what the consent or delegation grants, lists the mailboxes, starts
// and renews watches, reads the fallback and works off the queue, bounded.
// Answers the connector with its health. Another organization's is a 404.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	if (typeof params?.id !== "string" || !ID.test(params.id)) return Response.json({ err: m.ECN_INVALID("id"), field: "id" }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const row = await connectorById(caller.organisationId, params.id);
	if (!row) return Response.json({ err: m.ECN_REFUSED.not_found, code: "not_found" }, { status: 404, headers: NO_STORE });
	if (row.status === "pending") return Response.json({ err: m.ECN_REFUSED.consent_pending, code: "consent_pending" }, { status: 409, headers: NO_STORE });
	const summary = await syncConnector(row, undefined, new Date(), true);
	await recordAuditEvent({ action: "email_safety.connector.sync", targetType: "email_connector", targetId: row.id, metadata: { provider: row.provider, mailboxes: summary.mailboxes, health: summary.health.join(",") || "ok" } }).catch(() => undefined);
	const fresh = await connectorById(caller.organisationId, row.id);
	return Response.json({ connector: fresh ? toView(fresh) : null, summary: { mailboxes: summary.mailboxes, renewed: summary.renewed, enqueued: summary.enqueued, processed: summary.drain?.processed ?? 0, flagged: summary.drain?.flagged ?? 0 } }, { headers: NO_STORE });
}

export const POST = withResolvedParams(withAudit(withRouteAccess("collector.manage", POSTHandler, { organisationWide: true })));
