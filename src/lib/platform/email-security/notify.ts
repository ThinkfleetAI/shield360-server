import type { EmailThreatSeverity, EmailThreatType } from "./types";

export type EmailThreatPayload = {
	threatType: EmailThreatType;
	severity: EmailThreatSeverity;
	senderAddress: string;
	senderDisplayName: string;
	recipientAddress: string;
	senderDomain: string;
	confidence: number;
	signals: Array<{ name: string; weight: number; detail: string }>;
	spfResult: string;
	dkimResult: string;
	dmarcResult: string;
	detectedAt: Date;
};

type NotificationTargets = {
	webhookUrl?: string;
	emailAddress?: string;
	teamsWebhookUrl?: string;
	slackWebhookUrl?: string;
	pagerdutyRoutingKey?: string;
};

const SEVERITY_EMOJI: Record<EmailThreatSeverity, string> = {
	critical: "\u{1F534}",
	high: "\u{1F7E0}",
	medium: "\u{1F7E1}",
	low: "\u{1F535}",
};

const SEVERITY_COLOR: Record<EmailThreatSeverity, string> = {
	critical: "#dc2626",
	high: "#ea580c",
	medium: "#ca8a04",
	low: "#2563eb",
};

const TYPE_LABEL: Record<EmailThreatType, string> = {
	phishing: "Phishing",
	bec: "Business Email Compromise",
	social_engineering: "Social Engineering",
	credential_harvest: "Credential Harvesting",
	impersonation: "Impersonation",
	spoofing: "Spoofing",
};

function formatTitle(t: EmailThreatPayload): string {
	return `${SEVERITY_EMOJI[t.severity]} Email Threat: ${TYPE_LABEL[t.threatType] || t.threatType}`;
}

function formatDescription(t: EmailThreatPayload): string {
	const parts = [
		`${TYPE_LABEL[t.threatType]} detected from ${t.senderAddress} to ${t.recipientAddress}.`,
		`Confidence: ${Math.round(t.confidence * 100)}%.`,
		`Auth: SPF=${t.spfResult}, DKIM=${t.dkimResult}, DMARC=${t.dmarcResult}.`,
	];
	if (t.signals.length > 0) {
		parts.push(`Signals: ${t.signals.map((s) => s.name.replace(/_/g, " ")).join(", ")}.`);
	}
	return parts.join(" ");
}

async function sendWebhook(url: string, payload: EmailThreatPayload): Promise<void> {
	try {
		await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				type: "email_security",
				threatType: payload.threatType,
				severity: payload.severity,
				senderAddress: payload.senderAddress,
				senderDisplayName: payload.senderDisplayName,
				recipientAddress: payload.recipientAddress,
				senderDomain: payload.senderDomain,
				confidence: payload.confidence,
				spfResult: payload.spfResult,
				dkimResult: payload.dkimResult,
				dmarcResult: payload.dmarcResult,
				detectedAt: payload.detectedAt.toISOString(),
				signals: payload.signals.map((s) => s.name),
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort: notification failure must not block the scan pipeline.
	}
}

async function sendTeamsWebhook(url: string, payload: EmailThreatPayload): Promise<void> {
	try {
		await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				"@type": "MessageCard",
				"@context": "http://schema.org/extensions",
				themeColor: SEVERITY_COLOR[payload.severity].replace("#", ""),
				summary: formatTitle(payload),
				sections: [
					{
						activityTitle: formatTitle(payload),
						facts: [
							{ name: "From", value: `${payload.senderDisplayName} <${payload.senderAddress}>` },
							{ name: "To", value: payload.recipientAddress },
							{ name: "Type", value: TYPE_LABEL[payload.threatType] || payload.threatType },
							{ name: "Severity", value: payload.severity },
							{ name: "Confidence", value: `${Math.round(payload.confidence * 100)}%` },
							{ name: "SPF/DKIM/DMARC", value: `${payload.spfResult}/${payload.dkimResult}/${payload.dmarcResult}` },
							{ name: "Detected", value: payload.detectedAt.toISOString() },
						],
						text: formatDescription(payload),
					},
				],
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort.
	}
}

async function sendSlackWebhook(url: string, payload: EmailThreatPayload): Promise<void> {
	try {
		await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				blocks: [
					{
						type: "header",
						text: { type: "plain_text", text: formatTitle(payload) },
					},
					{
						type: "section",
						text: { type: "mrkdwn", text: formatDescription(payload) },
					},
					{
						type: "section",
						fields: [
							{ type: "mrkdwn", text: `*From:*\n${payload.senderAddress}` },
							{ type: "mrkdwn", text: `*To:*\n${payload.recipientAddress}` },
							{ type: "mrkdwn", text: `*Type:*\n${TYPE_LABEL[payload.threatType]}` },
							{ type: "mrkdwn", text: `*Confidence:*\n${Math.round(payload.confidence * 100)}%` },
						],
					},
				],
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort.
	}
}

async function sendPagerDuty(routingKey: string, payload: EmailThreatPayload): Promise<void> {
	const pdSeverity = payload.severity === "low" ? "info" : payload.severity === "medium" ? "warning" : payload.severity === "high" ? "error" : "critical";
	try {
		await fetch("https://events.pagerduty.com/v2/enqueue", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				routing_key: routingKey,
				event_action: "trigger",
				payload: {
					summary: `${TYPE_LABEL[payload.threatType]}: ${payload.senderAddress} → ${payload.recipientAddress} (${Math.round(payload.confidence * 100)}%)`,
					severity: pdSeverity,
					source: "shield360-email-security",
					component: "email-scanner",
					custom_details: {
						sender: payload.senderAddress,
						recipient: payload.recipientAddress,
						domain: payload.senderDomain,
						spf: payload.spfResult,
						dkim: payload.dkimResult,
						dmarc: payload.dmarcResult,
						detected_at: payload.detectedAt.toISOString(),
					},
				},
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort.
	}
}

/**
 * Dispatch an email threat notification to all configured channels.
 * Never throws — notification failure must not block scanning.
 */
export async function notifyEmailThreat(
	targets: NotificationTargets,
	payload: EmailThreatPayload,
): Promise<void> {
	const promises: Promise<void>[] = [];
	if (targets.webhookUrl) promises.push(sendWebhook(targets.webhookUrl, payload));
	if (targets.teamsWebhookUrl) promises.push(sendTeamsWebhook(targets.teamsWebhookUrl, payload));
	if (targets.slackWebhookUrl) promises.push(sendSlackWebhook(targets.slackWebhookUrl, payload));
	if (targets.pagerdutyRoutingKey) promises.push(sendPagerDuty(targets.pagerdutyRoutingKey, payload));
	await Promise.allSettled(promises);
}
