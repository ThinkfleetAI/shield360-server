import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport, senderOf } from "@/lib/alerts/email/transport";

// Invitation emails, sent through the same transport as alert email (SES in
// the hosted deployments, SMTP for self-hosted installs).
//
// Off unless SHIELD360_INVITATION_EMAILS=true and email is configured, so a
// deployment that has not set up a verified sender sends nothing. Failures
// are logged without the address or the link: the link carries a bearer
// token, and neither belongs in a log.

type Env = Record<string, string | undefined>;

export function invitationEmailsEnabled(env: Env = process.env): boolean {
	return (env.SHIELD360_INVITATION_EMAILS || "").trim().toLowerCase() === "true" && emailSetup(env).available;
}

/** The app's own address, for links. */
export function appUrl(env: Env = process.env): string {
	return (env.NEXTAUTH_URL || "").replace(/\/$/, "");
}

export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/** One line, bounded: names come from people and end up in a subject header. */
export const plain = (value: string, max = 120) => value.replace(/[\r\n\t]+/g, " ").trim().slice(0, max);

export type InvitationEmail = {
	to: string;
	organisationName: string;
	inviterName?: string | null;
	/** Built by the server, never taken from a request. */
	link: string;
};

export function renderInvitationEmail(input: InvitationEmail) {
	const m = getMessage();
	const organisation = plain(input.organisationName) || m.INVITATION_EMAIL_FALLBACK_ORGANISATION;
	const inviter = input.inviterName ? plain(input.inviterName, 80) : null;
	const subject = m.INVITATION_EMAIL_SUBJECT(organisation);
	const intro = m.INVITATION_EMAIL_INTRO(organisation, inviter);
	const text = `${intro}\n\n${m.INVITATION_EMAIL_ACTION}: ${input.link}\n\n${m.INVITATION_EMAIL_FOOTER}`;
	const html = `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(input.link)}">${escapeHtml(
		m.INVITATION_EMAIL_ACTION
	)}</a></p><p style="color:#78716c;font-size:12px">${escapeHtml(m.INVITATION_EMAIL_FOOTER)}</p>`;
	return { subject, text, html };
}

/** Send one invitation. Returns whether it was sent; never throws. */
export async function sendInvitationEmail(input: InvitationEmail, env: Env = process.env): Promise<boolean> {
	if (!invitationEmailsEnabled(env)) return false;
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		// SHIELD: invitations may come from their own sender (SHIELD360_INVITATION_EMAIL_FROM), not the alerts one.
		const from = senderOf(env.SHIELD360_INVITATION_EMAIL_FROM) || undefined;
		await transport.send({ to: [input.to], ...renderInvitationEmail(input), ...(from ? { from } : {}) });
		return true;
	} catch (error) {
		console.error(`Invitation email was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
