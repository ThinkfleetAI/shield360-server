import getMessage from "@/constants/messages";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// POST /api/organisation/invitation-email — email a Base316 team invitation.
//
// SHIELD: plans (hosted SaaS). Base316's <TeamMembers /> returns an
// invitation's token once and leaves sending it to the application. The
// browser hands the token here; the server checks with Base316 that it is a
// live invitation for that address, builds
// the link itself (never from the request), and sends it. So this cannot be
// used to mail an arbitrary link, or to mail anybody who was not invited.
// The token is never logged or stored.

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const TOKEN = /^[A-Za-z0-9_-]{16,256}$/;
const PER_HOUR = 30;

async function handler(request: Request) {
	const m = getMessage();
	const { usesBase316 } = await import("@/lib/base316/config");
	if (!usesBase316()) return Response.json({ err: "Not found" }, { status: 404 });

	let body: { email?: unknown; token?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
	const token = typeof body?.token === "string" ? body.token.trim() : "";
	if (!EMAIL.test(email) || email.length > 254 || !TOKEN.test(token)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}

	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return Response.json({ err: m.NO_ORGANISATION_SELECTED }, { status: 400 });

	const limit = await getLimiter().consume(`invitation-email:${principal.userId}`, PER_HOUR, 60 * 60 * 1000);
	if (!limit.allowed) return Response.json({ err: m.INVITATION_EMAIL_RATE_LIMITED }, { status: 429 });

	const { previewInvitation } = await import("@/lib/base316/api");
	const preview = await previewInvitation(token).catch(() => null);
	const { default: prisma } = await import("@/lib/prisma");
	const organisation = await prisma.organisation.findUnique({
		where: { id: principal.organisationId },
		select: { name: true },
	});
	// The token is the inviter's alone (Base316 returns it once), so a live
	// invitation for this address is the proof; the organisation is ours.
	if (!preview || preview.email?.trim().toLowerCase() !== email || !organisation) {
		return Response.json({ err: m.INVITATION_EMAIL_MISMATCH }, { status: 400 });
	}

	const { appUrl, invitationEmailsEnabled, sendInvitationEmail } = await import("@/lib/mail/invitations");
	if (!invitationEmailsEnabled()) return Response.json({ sent: false, reason: "disabled" });

	const inviter = await prisma.user.findUnique({ where: { id: principal.userId }, select: { name: true } });
	const sent = await sendInvitationEmail({
		to: email,
		organisationName: organisation.name,
		inviterName: inviter?.name,
		link: `${appUrl()}/invitation?invitation=${encodeURIComponent(token)}`,
	});
	return sent ? Response.json({ sent: true }) : Response.json({ sent: false, err: m.INVITATION_EMAIL_NOT_SENT }, { status: 502 });
}

export const POST = withCurrentOrganisationPermission("organisation.members", handler);
