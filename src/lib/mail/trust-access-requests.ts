import getMessage from "@/constants/messages";
import { platformAdmins } from "@/lib/access/platform-admin";
import { emailSetup, getEmailTransport } from "@/lib/alerts/email/transport";
import { escapeHtml } from "@/lib/mail/invitations";
import type { AccessRequestInput } from "@/lib/trust/access-requests";

// SHIELD: trust center — tells Shield360's staff (every SHIELD360_PLATFORM_ADMINS
// address) that someone asked to read a request-only policy. Everything in it
// was typed by an anonymous visitor (already one line each, lib/demo/leads.ts
// leadText), and is escaped in the HTML. Never throws, never logs addresses.

type Env = Record<string, string | undefined>;

export async function notifyTrustAccessRequest(request: AccessRequestInput, env: Env = process.env): Promise<boolean> {
	const to = Array.from(platformAdmins(env));
	if (!to.length || !emailSetup(env).available) return false;
	const m = getMessage();
	const appBase = (env.NEXTAUTH_URL || "").replace(/\/$/, "");
	const rows: [string, string][] = [
		[m.TRUST_EMAIL_NAME, request.name],
		[m.TRUST_EMAIL_EMAIL, request.email],
		[m.TRUST_EMAIL_COMPANY, request.company],
		[m.TRUST_EMAIL_POLICIES, request.policies.map((slug) => m.TRUST_POLICY_TITLES[slug] ?? slug).join(", ")],
		[m.TRUST_EMAIL_REASON, request.reason || "—"],
	];
	const link = appBase ? `${appBase}/settings/super-admin/trust-center` : "";
	try {
		const transport = await getEmailTransport(env);
		if (!transport) return false;
		await transport.send({
			to,
			subject: m.TRUST_EMAIL_SUBJECT(request.name, request.company),
			text: [...rows.map(([label, value]) => `${label}: ${value}`), "", link ? `${m.TRUST_EMAIL_ACTION}: ${link}` : ""].join("\n").trim(),
			html: `<table>${rows
				.map(([label, value]) => `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
				.join("")}</table>${link ? `<p><a href="${escapeHtml(link)}">${escapeHtml(m.TRUST_EMAIL_ACTION)}</a></p>` : ""}`,
		});
		return true;
	} catch (error) {
		console.error(`Trust center access request notice was not sent: ${error instanceof Error ? error.name : "error"}`);
		return false;
	}
}
