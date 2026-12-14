import type { AnomalySeverity, AnomalyType } from "./types";

type ThreatPayload = {
	anomalyType: AnomalyType;
	severity: AnomalySeverity;
	upn: string;
	description: string;
	isServiceAccount: boolean;
	detectedAt: Date;
	ipAddress?: string;
	country?: string;
};

type NotificationTargets = {
	webhookUrl?: string;
	emailAddress?: string;
	teamsWebhookUrl?: string;
	slackWebhookUrl?: string;
	pagerdutyRoutingKey?: string;
};

const SEVERITY_EMOJI: Record<AnomalySeverity, string> = {
	critical: "🔴",
	high: "🟠",
	medium: "🟡",
	low: "🔵",
};

const SEVERITY_COLOR: Record<AnomalySeverity, string> = {
	critical: "#dc2626",
	high: "#ea580c",
	medium: "#ca8a04",
	low: "#2563eb",
};

function formatTitle(t: ThreatPayload): string {
	const prefix = t.isServiceAccount ? "Service Account Alert" : "Account Alert";
	return `${SEVERITY_EMOJI[t.severity]} ${prefix}: ${t.anomalyType.replace(/_/g, " ")}`;
}

async function sendWebhook(url: string, payload: ThreatPayload): Promise<void> {
	try {
		await fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				type: "account_protection",
				anomalyType: payload.anomalyType,
				severity: payload.severity,
				upn: payload.upn,
				description: payload.description,
				isServiceAccount: payload.isServiceAccount,
				detectedAt: payload.detectedAt.toISOString(),
				ipAddress: payload.ipAddress,
				country: payload.country,
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort: notification failure must not block the detection pipeline.
	}
}

async function sendTeamsWebhook(url: string, payload: ThreatPayload): Promise<void> {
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
							{ name: "Account", value: payload.upn },
							{ name: "Severity", value: payload.severity },
							{ name: "Type", value: payload.anomalyType.replace(/_/g, " ") },
							{ name: "Detected", value: payload.detectedAt.toISOString() },
							...(payload.ipAddress ? [{ name: "IP", value: payload.ipAddress }] : []),
							...(payload.country ? [{ name: "Country", value: payload.country }] : []),
						],
						text: payload.description,
					},
				],
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort.
	}
}

async function sendSlackWebhook(url: string, payload: ThreatPayload): Promise<void> {
	try {
		const fields = [
			{ type: "mrkdwn", text: `*Account:*\n${payload.upn}` },
			{ type: "mrkdwn", text: `*Severity:*\n${payload.severity}` },
		];
		if (payload.ipAddress) fields.push({ type: "mrkdwn", text: `*IP:*\n${payload.ipAddress}` });
		if (payload.country) fields.push({ type: "mrkdwn", text: `*Country:*\n${payload.country}` });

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
						text: { type: "mrkdwn", text: payload.description },
					},
					{ type: "section", fields },
				],
			}),
			signal: AbortSignal.timeout(10_000),
		});
	} catch {
		// Best-effort.
	}
}

async function sendPagerDuty(routingKey: string, payload: ThreatPayload): Promise<void> {
	const pdSeverity = payload.severity === "low" ? "info" : payload.severity === "medium" ? "warning" : payload.severity === "high" ? "error" : "critical";
	try {
		await fetch("https://events.pagerduty.com/v2/enqueue", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				routing_key: routingKey,
				event_action: "trigger",
				payload: {
					summary: `${payload.anomalyType.replace(/_/g, " ")}: ${payload.upn} — ${payload.description}`,
					severity: pdSeverity,
					source: "shield360-account-protection",
					component: payload.isServiceAccount ? "service-account" : "user-account",
					custom_details: {
						upn: payload.upn,
						ip: payload.ipAddress,
						country: payload.country,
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
 * Dispatch a threat notification to all configured channels.
 * Never throws — notification failure must not block detection.
 */
export async function notifyAccountThreat(
	targets: NotificationTargets,
	payload: ThreatPayload,
): Promise<void> {
	const promises: Promise<void>[] = [];
	if (targets.webhookUrl) promises.push(sendWebhook(targets.webhookUrl, payload));
	if (targets.teamsWebhookUrl) promises.push(sendTeamsWebhook(targets.teamsWebhookUrl, payload));
	if (targets.slackWebhookUrl) promises.push(sendSlackWebhook(targets.slackWebhookUrl, payload));
	if (targets.pagerdutyRoutingKey) promises.push(sendPagerDuty(targets.pagerdutyRoutingKey, payload));
	await Promise.allSettled(promises);
}
