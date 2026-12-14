import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { demoLeadRecipients } from "@/lib/demo/leads";
import { escapeHtml } from "@/lib/mail/invitations";
import type { ToolkitLeadInput } from "@/lib/toolkit/leads";

// SHIELD: compliance toolkit — tells the sales inbox (SHIELD360_DEMO_LEADS_TO,
// shared with the demo form) about each download. Sent through the alert email
// transport when one is configured; never throws, never logs addresses.

type Env = Record<string, string | undefined>;

export async function sendToolkitLeadNotice(lead: ToolkitLeadInput, env: Env = process.env): Promise<boolean> {
	const to = demoLeadRecipients(env);
	if (!to.length || !emailSetup(env).available) return false;
	const m = getMessage();
	const rows: [string, string][] = [
		[m.TOOLKIT_LEAD_EMAIL_NAME, lead.name],
		[m.TOOLKIT_LEAD_EMAIL_EMAIL, lead.email],
		[m.TOOLKIT_LEAD_EMAIL_COMPANY, lead.company],
		[m.TOOLKIT_LEAD_EMAIL_ROLE, lead.role],
		[m.TOOLKIT_LEAD_EMAIL_KITS, lead.kits.join(", ")],
		[m.TOOLKIT_LEAD_EMAIL_SOURCE, lead.source || "—"],
	];
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({
			to,
			subject: m.TOOLKIT_LEAD_EMAIL_SUBJECT(lead.name, lead.company),
			text: rows.map(([label, value]) => `${label}: ${value}`).join("\n"),
			html: `<table>${rows
				.map(([label, value]) => `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
				.join("")}</table>`,
		});
		return true;
	} catch (error) {
		console.error(`Toolkit lead notice was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
