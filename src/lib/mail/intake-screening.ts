import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { appUrl, escapeHtml } from "@/lib/mail/invitations";

// SHIELD: EU AI Act Art. 5 — asks the person who filed an AI request to answer
// its prohibited-practice screening, when the request arrived without it (from
// Microsoft Copilot or the Office add-in, or from before screening existed).
// Sent through the alert email transport whenever one is configured. The mail
// carries the asset type and a link, never text the person typed; it never
// throws and never logs the address.

type Env = Record<string, string | undefined>;

export async function sendScreeningRequest(input: { to: string; assetType: string; path: string }, env: Env = process.env): Promise<boolean> {
	if (!input.to || !emailSetup(env).available) return false;
	const base = appUrl(env);
	if (!base) return false;
	const m = getMessage();
	const body = m.INTAKE_SCREENING_EMAIL_BODY(m.INVENTORY_TYPE_LABELS[input.assetType] || input.assetType);
	const link = `${base}${input.path}`;
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({
			to: [input.to],
			subject: m.INTAKE_SCREENING_EMAIL_SUBJECT,
			text: `${body}\n\n${m.INTAKE_SCREENING_EMAIL_ACTION}: ${link}`,
			html: `<p>${escapeHtml(body)}</p><p><a href="${escapeHtml(link)}">${escapeHtml(m.INTAKE_SCREENING_EMAIL_ACTION)}</a></p>`,
		});
		return true;
	} catch (error) {
		console.error(`Screening request was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
