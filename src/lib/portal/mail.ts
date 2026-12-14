import getMessage from "@/constants/messages";
import { platformAdmins } from "@/lib/access/platform-admin";
import { getEmailTransport } from "@/lib/alerts/email/transport";
import { escapeHtml, plain } from "@/lib/mail/invitations";
import { portalUrl } from "@/lib/portal/host";

// SHIELD: customer portal — the portal's email: sign-in links, invitations,
// password resets and support notifications. Sent through the alert email
// transport (SES in the hosted deployments). Links are built here from
// SHIELD360_PORTAL_HOST, never from a request. Failures are logged without
// the address or the link: a link carries a bearer token.

type Env = Record<string, string | undefined>;

export type PortalEmail = { subject: string; text: string; html: string };

function render(intro: string, action: string | null, link: string | null, footer: string): { text: string; html: string } {
	const lines = [intro];
	if (action && link) lines.push(`${action}: ${link}`);
	lines.push(footer);
	const html = [
		`<p>${escapeHtml(intro).replace(/\n/g, "<br>")}</p>`,
		action && link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(action)}</a></p>` : "",
		`<p style="color:#78716c;font-size:12px">${escapeHtml(footer)}</p>`,
	].join("");
	return { text: lines.join("\n\n"), html };
}

/** Sends one message to `to`. Returns whether it went; never throws. */
export async function sendPortalEmail(to: string[], email: PortalEmail, env: Env = process.env): Promise<boolean> {
	const recipients = Array.from(new Set(to.filter(Boolean)));
	if (!recipients.length) return false;
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({ to: recipients, ...email });
		return true;
	} catch (error) {
		console.error(`Portal email was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}

export type LinkPurpose = "magic_link" | "invite" | "password_reset";

const LINK_PATH: Record<LinkPurpose, string> = {
	magic_link: "/magic-link",
	invite: "/accept-invite",
	password_reset: "/reset-password",
};

/** The emailed link for a token, or null when the portal host is not configured. */
export function portalTokenLink(purpose: LinkPurpose, token: string, env?: Env): string | null {
	return portalUrl(`${LINK_PATH[purpose]}?token=${encodeURIComponent(token)}`, env);
}

export function renderLinkEmail(purpose: LinkPurpose, link: string, customerName: string, inviter?: string | null): PortalEmail {
	const m = getMessage();
	const customer = plain(customerName) || m.PORTAL_BRAND;
	if (purpose === "invite") {
		return { subject: m.PORTAL_EMAIL_INVITE_SUBJECT(customer), ...render(m.PORTAL_EMAIL_INVITE_INTRO(customer, inviter ? plain(inviter, 80) : null), m.PORTAL_EMAIL_INVITE_ACTION, link, m.PORTAL_EMAIL_FOOTER) };
	}
	if (purpose === "password_reset") {
		return { subject: m.PORTAL_EMAIL_RESET_SUBJECT, ...render(m.PORTAL_EMAIL_RESET_INTRO, m.PORTAL_EMAIL_RESET_ACTION, link, m.PORTAL_EMAIL_FOOTER) };
	}
	return { subject: m.PORTAL_EMAIL_MAGIC_SUBJECT, ...render(m.PORTAL_EMAIL_MAGIC_INTRO, m.PORTAL_EMAIL_MAGIC_ACTION, link, m.PORTAL_EMAIL_FOOTER) };
}

export type TicketEmailFacts = { id: string; number: number; subject: string; customerName: string };

/** To Shield360's staff (every SHIELD360_PLATFORM_ADMINS address): a new ticket or a customer's reply. */
export async function notifyStaff(kind: "new_ticket" | "customer_reply", ticket: TicketEmailFacts, excerpt: string, env: Env = process.env): Promise<boolean> {
	const m = getMessage();
	const to = Array.from(platformAdmins(env));
	const appBase = (env.NEXTAUTH_URL || "").replace(/\/$/, "");
	const link = appBase ? `${appBase}/settings/super-admin/support?ticket=${encodeURIComponent(ticket.id)}` : null;
	const subject = kind === "new_ticket"
		? m.PORTAL_EMAIL_STAFF_NEW_SUBJECT(ticket.number, plain(ticket.customerName), plain(ticket.subject))
		: m.PORTAL_EMAIL_STAFF_REPLY_SUBJECT(ticket.number, plain(ticket.customerName), plain(ticket.subject));
	const intro = `${kind === "new_ticket" ? m.PORTAL_EMAIL_STAFF_NEW_INTRO : m.PORTAL_EMAIL_STAFF_REPLY_INTRO}\n\n${plain(excerpt, 500)}`;
	return sendPortalEmail(to, { subject, ...render(intro, m.PORTAL_EMAIL_OPEN_TICKET, link, m.PORTAL_EMAIL_FOOTER) }, env);
}

export type AccessRequestEmailFacts = { id: string; name: string; email: string; company: string; message: string | null };

/**
 * To Shield360's staff (every SHIELD360_PLATFORM_ADMINS address): someone
 * asked for portal access. Everything in it was typed by an anonymous visitor,
 * so it is flattened to plain lines (plain) and escaped in the HTML (render).
 */
export async function notifyAccessRequest(request: AccessRequestEmailFacts, env: Env = process.env): Promise<boolean> {
	const m = getMessage();
	const to = Array.from(platformAdmins(env));
	const appBase = (env.NEXTAUTH_URL || "").replace(/\/$/, "");
	const link = appBase ? `${appBase}/settings/super-admin/portal-customers?tab=requests` : null;
	const name = plain(request.name);
	const company = plain(request.company, 200);
	const subject = m.PORTAL_EMAIL_ACCESS_REQUEST_SUBJECT(name, company);
	const intro = [m.PORTAL_EMAIL_ACCESS_REQUEST_INTRO(name, plain(request.email, 254), company), request.message ? plain(request.message, 2000) : ""].filter(Boolean).join("\n\n");
	return sendPortalEmail(to, { subject, ...render(intro, m.PORTAL_EMAIL_ACCESS_REQUEST_ACTION, link, m.PORTAL_EMAIL_FOOTER) }, env);
}

/** To the customer's people on a ticket: a staff reply or a status change. */
export async function notifyCustomer(
	kind: "staff_reply" | "status_change",
	ticket: TicketEmailFacts,
	to: string[],
	detail: string,
	env: Env = process.env
): Promise<boolean> {
	const m = getMessage();
	const link = portalUrl(`/support/${encodeURIComponent(ticket.id)}`, env);
	const subject = kind === "staff_reply" ? m.PORTAL_EMAIL_CUSTOMER_REPLY_SUBJECT(ticket.number, plain(ticket.subject)) : m.PORTAL_EMAIL_CUSTOMER_STATUS_SUBJECT(ticket.number, plain(ticket.subject));
	const intro = kind === "staff_reply" ? `${m.PORTAL_EMAIL_CUSTOMER_REPLY_INTRO}\n\n${plain(detail, 500)}` : m.PORTAL_EMAIL_CUSTOMER_STATUS_INTRO(detail);
	return sendPortalEmail(to, { subject, ...render(intro, m.PORTAL_EMAIL_OPEN_TICKET, link, m.PORTAL_EMAIL_FOOTER) }, env);
}
