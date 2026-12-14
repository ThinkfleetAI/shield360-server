// Sending alert email.
//
// Shield360 has no mail server of its own, so email goes through one of two
// transports, chosen by environment:
//
//   ses    Amazon SES (API v2). The hosted deployments use this, with the
//          pod's IAM role (IRSA) granting ses:SendEmail.
//          ALERTS_EMAIL_FROM          the verified sender, e.g. alerts@shield360.ai
//          ALERTS_SES_REGION          the SES region (else AWS_REGION)
//          ALERTS_SES_CONFIGURATION_SET  optional, for bounce and complaint tracking
//
//   smtp   Any SMTP server, for self-hosted installs.
//          ALERTS_EMAIL_FROM, ALERTS_SMTP_HOST, ALERTS_SMTP_PORT (587),
//          ALERTS_SMTP_SECURE ("true" for implicit TLS, usually port 465),
//          ALERTS_SMTP_USER, ALERTS_SMTP_PASSWORD
//
// ALERTS_EMAIL_TRANSPORT ("ses" or "smtp") picks one explicitly; otherwise an
// SMTP host means SMTP, and an SES or AWS region means SES. With neither — or
// with no sender address — email is unavailable: email channels say so, and
// their deliveries are skipped rather than retried. Nothing fails to start.
//
// See docs/runbooks/alerts-email.md for what the SES account needs.

export type EmailAttachment = { filename: string; contentType: string; content: Uint8Array };

export type EmailMessage = {
	to: string[];
	subject: string;
	text: string;
	html: string;
	/** SHIELD: files sent with the message (the AI spend & risk report's PDF). */
	attachments?: EmailAttachment[];
	/**
	 * SHIELD: a sender for this message instead of ALERTS_EMAIL_FROM (team
	 * invitations). Used only when it is a well-formed address; it must be one
	 * the transport may send as (a verified domain for SES).
	 */
	from?: string;
};

export type EmailTransport = { name: "ses" | "smtp"; send(message: EmailMessage): Promise<void> };

export type EmailSetup =
	| { available: true; transport: "ses"; from: string; region: string; configurationSet?: string }
	| {
			available: true;
			transport: "smtp";
			from: string;
			host: string;
			port: number;
			secure: boolean;
			user?: string;
	  }
	| { available: false; reason: "no_sender" | "no_transport" | "bad_transport" };

type Env = Record<string, string | undefined>;

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** A sender, as "alerts@example.com" or "Shield360 Alerts <alerts@example.com>". */
export function senderOf(raw: string | undefined): string | null {
	const value = (raw || "").trim();
	if (!value || /[\r\n]/.test(value)) return null;
	const address = /<([^>]+)>\s*$/.exec(value)?.[1] || value;
	return EMAIL.test(address) ? value : null;
}

/** How email would be sent with this environment. Reads nothing but `env`. */
export function emailSetup(env: Env = process.env): EmailSetup {
	const choice = (env.ALERTS_EMAIL_TRANSPORT || "").trim().toLowerCase();
	const smtpHost = (env.ALERTS_SMTP_HOST || "").trim();
	const region = (env.ALERTS_SES_REGION || env.AWS_REGION || env.AWS_DEFAULT_REGION || "").trim();
	const transport = choice || (smtpHost ? "smtp" : region ? "ses" : "");
	if (!transport) return { available: false, reason: "no_transport" };
	if (transport !== "ses" && transport !== "smtp") return { available: false, reason: "bad_transport" };
	const from = senderOf(env.ALERTS_EMAIL_FROM);
	if (!from) return { available: false, reason: "no_sender" };
	if (transport === "ses") {
		if (!region) return { available: false, reason: "no_transport" };
		const configurationSet = (env.ALERTS_SES_CONFIGURATION_SET || "").trim() || undefined;
		return { available: true, transport: "ses", from, region, ...(configurationSet ? { configurationSet } : {}) };
	}
	if (!smtpHost) return { available: false, reason: "no_transport" };
	const port = Number(env.ALERTS_SMTP_PORT || 587);
	return {
		available: true,
		transport: "smtp",
		from,
		host: smtpHost,
		port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 587,
		secure: (env.ALERTS_SMTP_SECURE || "").toLowerCase() === "true",
		...(env.ALERTS_SMTP_USER ? { user: env.ALERTS_SMTP_USER } : {}),
	};
}

let cached: { key: string; transport: EmailTransport } | null = null;

/** The transport this deployment sends with, or null when email is not set up. */
export async function getEmailTransport(env: Env = process.env): Promise<EmailTransport | null> {
	const setup = emailSetup(env);
	if (!setup.available) return null;
	const key = JSON.stringify(setup);
	if (cached?.key === key) return cached.transport;

	let transport: EmailTransport;
	if (setup.transport === "ses") {
		const { SESv2Client, SendEmailCommand } = await import("@aws-sdk/client-sesv2");
		const client = new SESv2Client({ region: setup.region });
		transport = {
			name: "ses",
			async send(message) {
				await client.send(
					new SendEmailCommand({
						FromEmailAddress: senderOf(message.from) || setup.from,
						Destination: { ToAddresses: message.to },
						Content: {
							Simple: {
								Subject: { Data: message.subject, Charset: "UTF-8" },
								Body: { Text: { Data: message.text, Charset: "UTF-8" }, Html: { Data: message.html, Charset: "UTF-8" } },
								...(message.attachments?.length
									? {
											Attachments: message.attachments.map((file) => ({
												FileName: file.filename,
												ContentType: file.contentType,
												RawContent: file.content,
												ContentDisposition: "ATTACHMENT" as const,
												ContentTransferEncoding: "BASE64" as const,
											})),
										}
									: {}),
							},
						},
						...(setup.configurationSet ? { ConfigurationSetName: setup.configurationSet } : {}),
					})
				);
			},
		};
	} else {
		const nodemailer = await import("nodemailer");
		const mailer = (nodemailer.default || nodemailer).createTransport({
			host: setup.host,
			port: setup.port,
			secure: setup.secure,
			...(setup.user ? { auth: { user: setup.user, pass: env.ALERTS_SMTP_PASSWORD || "" } } : {}),
		});
		transport = {
			name: "smtp",
			async send(message) {
				await mailer.sendMail({
					from: senderOf(message.from) || setup.from,
					to: message.to.join(", "),
					subject: message.subject,
					text: message.text,
					html: message.html,
					...(message.attachments?.length
						? { attachments: message.attachments.map((file) => ({ filename: file.filename, contentType: file.contentType, content: Buffer.from(file.content) })) }
						: {}),
				});
			},
		};
	}
	cached = { key, transport };
	return transport;
}

/** For tests. */
export function resetEmailTransport() {
	cached = null;
}
