import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getSignInCa, revokeSignInCertificate, rotateSignInCa } from "@/lib/platform/edge/firewall-store";
import { isSerial } from "@/lib/platform/edge/sign-in-ca";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: L4 sign-in — the CA that issues per-person client certificates on
// the current environment's Edge instances (cli/internal/edge/l4).
//   GET  — when it was last rotated, and the revocations still in force.
//   POST { op: "rotate" } — every instance makes a new CA; every certificate
//        issued so far stops working (people sign in again).
//   POST { op: "revoke", serial } — one certificate (its serial, from the
//        l4.grant event) is refused on every instance.
// Reaches Edge in the signed policy's edgeSignInCa section. Reading needs
// collector.read, changing collector.manage; changes are audited.

const MAX_BODY = 4 * 1024;
const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await getSignInCa(session.databaseConfigId), { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		body = JSON.parse(text);
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const { op, serial } = (body && typeof body === "object" ? body : {}) as { op?: unknown; serial?: unknown };
	if (op === "rotate") {
		const view = await rotateSignInCa(session.databaseConfigId, session.userId);
		await recordAuditEvent({ action: "edge.sign_in_ca.rotate", targetType: "edge_firewall", targetId: session.databaseConfigId, metadata: { tenantId: session.databaseConfigId } }).catch(() => undefined);
		return Response.json(view, { headers: NO_STORE });
	}
	if (op === "revoke") {
		if (!isSerial(serial)) return Response.json({ err: m.EFW_SIGN_IN_CA_BAD_SERIAL, field: "serial" }, { status: 400 });
		const view = await revokeSignInCertificate(session.databaseConfigId, session.userId, serial);
		await recordAuditEvent({ action: "edge.sign_in_ca.revoke", targetType: "edge_firewall", targetId: session.databaseConfigId, metadata: { tenantId: session.databaseConfigId, serial: serial.toLowerCase() } }).catch(() => undefined);
		return Response.json(view, { headers: NO_STORE });
	}
	return Response.json({ err: m.MALFORMED_INPUTS, field: "op" }, { status: 400 });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
