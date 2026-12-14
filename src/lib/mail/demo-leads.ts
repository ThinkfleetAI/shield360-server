import getMessage from "@/constants/messages";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { demoLeadRecipients, type DemoLeadInput } from "@/lib/demo/leads";
import { escapeHtml } from "@/lib/mail/invitations";

// SHIELD: gated demo — tells the sales inbox (SHIELD360_DEMO_LEADS_TO) about
// each person who asked to see Shield360. Sent through the alert email
// transport when one is configured; never throws, never logs addresses.

type Env = Record<string, string | undefined>;

export async function sendDemoLeadNotice(
	lead: DemoLeadInput & { expiresAt: Date },
	env: Env = process.env
): Promise<boolean> {
	const to = demoLeadRecipients(env);
	if (!to.length || !emailSetup(env).available) return false;
	const m = getMessage();
	const rows: [string, string][] = [
		[m.DEMO_LEAD_EMAIL_NAME, lead.name],
		[m.DEMO_LEAD_EMAIL_EMAIL, lead.email],
		[m.DEMO_LEAD_EMAIL_COMPANY, lead.company],
		[m.DEMO_LEAD_EMAIL_ROLE, lead.role],
		[m.DEMO_LEAD_EMAIL_TEAM_SIZE, lead.teamSize || "—"],
		[m.DEMO_LEAD_EMAIL_SOURCE, lead.source || "—"],
		[m.DEMO_LEAD_EMAIL_PASS_EXPIRES, lead.expiresAt.toISOString().slice(0, 10)],
	];
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({
			to,
			subject: m.DEMO_LEAD_EMAIL_SUBJECT(lead.name, lead.company),
			text: rows.map(([label, value]) => `${label}: ${value}`).join("\n"),
			html: `<table>${rows
				.map(([label, value]) => `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
				.join("")}</table>`,
		});
		return true;
	} catch (error) {
		console.error(`Demo lead notice was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
