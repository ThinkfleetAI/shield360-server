import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { appUrl, escapeHtml, plain } from "@/lib/mail/invitations";

// Plan notices to an organisation's owners (hosted SaaS): today, the warning
// before an idle free organisation is closed. Sent through the alert email
// transport whenever one is configured; never throws, never logs addresses.

type Env = Record<string, string | undefined>;

export async function sendIdleWarning(
	input: { to: string[]; organisationName: string; idleDays: number; closeInDays: number },
	env: Env = process.env
): Promise<boolean> {
	if (!input.to.length || !emailSetup(env).available) return false;
	const m = getMessage();
	const organisation = plain(input.organisationName) || m.INVITATION_EMAIL_FALLBACK_ORGANISATION;
	const body = m.IDLE_WARNING_EMAIL_BODY(organisation, input.idleDays, input.closeInDays);
	const link = `${appUrl(env)}/login`;
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({
			to: input.to,
			subject: m.IDLE_WARNING_EMAIL_SUBJECT(organisation),
			text: `${body}\n\n${m.IDLE_WARNING_EMAIL_ACTION}: ${link}`,
			html: `<p>${escapeHtml(body)}</p><p><a href="${escapeHtml(link)}">${escapeHtml(m.IDLE_WARNING_EMAIL_ACTION)}</a></p>`,
		});
		return true;
	} catch (error) {
		console.error(`Idle warning was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
