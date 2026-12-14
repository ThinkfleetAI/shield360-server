import getMessage from "@/constants/messages";
import { looksLikeOfficeAddinToken } from "@/constants/office-addin";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { createAddinSession, mailboxLimit, parseHost, revokeAddinSession } from "@/lib/platform/office-addin/sessions";
import { principalForBoundConfig } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — signing the Office add-in in and out.
//
// POST   /api/office-addin/connect { host }
//   Called by /office-addin/connect.html, which the add-in opens in an Office
//   dialog on this server. The person is signed in to Shield360 there (with
//   their company's identity provider when SSO is set up); this mints a token
//   for the environment they are working in and the page hands it to the
//   add-in. A browser session only: neither an API key nor an add-in token
//   can mint one. The token is returned once and only its hash is kept.
// DELETE /api/office-addin/connect
//   With the add-in token as the Bearer: signs that token out.

async function POSTHandler(request: Request) {
	const m = getMessage();
	if ((request.headers.get("authorization") || "").startsWith("Bearer ")) {
		return Response.json({ err: m.OFFICE_ADDIN_SESSION_ONLY }, { status: 403 });
	}
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.OFFICE_ADDIN_INVALID_BODY }, { status: 400 });
	const host = parseHost((body as Record<string, unknown>).host);

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	// A member of the environment's organisation; their role decides the rest,
	// route by route, on every request the add-in makes.
	const principal = await principalForBoundConfig("user", session.userId, session.databaseConfigId);
	if (!principal?.organisationId) return Response.json({ err: m.OFFICE_ADDIN_NOT_A_MEMBER }, { status: 403 });

	// SHIELD: security-first pricing — a new Outlook mailbox counts against Free's mailboxes (no-op on paid plans and self-hosted).
	if (host === "outlook") {
		const denied = await mailboxLimit(session.userId, principal.organisationId);
		if (denied) return denied;
	}

	try {
		const created = await createAddinSession(session.userId, session.databaseConfigId, host);
		await recordAuditEvent({
			action: "office_addin.connect",
			category: "change",
			targetType: "office_addin_session",
			targetId: created.id,
			metadata: { tenantId: session.databaseConfigId, host },
		});
		return Response.json(
			{ data: { token: created.token, expiresAt: created.expiresAt.toISOString() } },
			{ status: 201, headers: { "Cache-Control": "no-store" } }
		);
	} catch (err) {
		consoleLog(`Office add-in sign-in failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

// Signing out must work whatever the licence: it only takes access away.
async function DELETEHandler(request: Request) {
	const header = request.headers.get("authorization") || "";
	const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
	if (!looksLikeOfficeAddinToken(token)) return Response.json({ err: getMessage().OFFICE_ADDIN_SIGN_IN_AGAIN }, { status: 401 });
	await revokeAddinSession(token).catch(() => false);
	return new Response(null, { status: 204 });
}

export const POST = withLicensedChange(POSTHandler);
export const DELETE = DELETEHandler;
