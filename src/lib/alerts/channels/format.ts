import getMessage from "@/constants/messages";
// SHIELD: identifying attributes are dropped again here, whoever built the message.
import { outboundAttributes } from "@/lib/alerts/outbound";
import type { AlertSeverity } from "@/lib/alerts/kinds";

// What each channel is sent. Pure: an alert in, a request body out.

// SHIELD: "investigation" is the AI analyst's "Investigation ready" follow-up.
// SHIELD: incidents — an incident was triggered (or escalated to you), acknowledged or resolved.
export type AlertMessageAction = "fire" | "resolve" | "test" | "investigation" | "incident_trigger" | "incident_acknowledge" | "incident_resolve";

/** SHIELD: incidents — what an incident notification adds to the alert it is queued against. */
export type IncidentMessagePart = {
	id: string;
	status: "triggered" | "acknowledged" | "resolved";
	service?: string | null;
	alertCount: number;
	/** Who acknowledged or resolved it, when a person did. */
	actorEmail?: string | null;
	/** The escalation level paged (0-based). */
	level?: number;
	/** Signed, single-use links (lib/incidents/links.ts); absent when none could be made. */
	acknowledgeUrl?: string | null;
	resolveUrl?: string | null;
};

export const isIncidentAction = (action: AlertMessageAction) =>
	action === "incident_trigger" || action === "incident_acknowledge" || action === "incident_resolve";

export type AlertMessage = {
	/** The delivery's id: a receiver can use it to drop a retried duplicate. */
	deliveryId: string;
	alertId: string;
	kind: string;
	severity: AlertSeverity;
	status: "firing" | "resolved";
	action: AlertMessageAction;
	title: string;
	body?: string | null;
	/** An absolute link to the alert's source in Shield360, when the deployment's address is known. */
	url?: string | null;
	firedAt: string;
	resolvedAt?: string | null;
	occurrences: number;
	value?: number | null;
	projectId?: string | null;
	projectName?: string | null;
	attributes: Record<string, string | number | boolean>;
	/** SHIELD: incidents — set on incident notifications only. */
	incident?: IncidentMessagePart | null;
};

/** The deployment's public address, for links in notifications. */
export function appBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
	const raw = env.SHIELD360_PUBLIC_URL || env.NEXTAUTH_URL || "";
	try {
		const url = new URL(raw);
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
	} catch {
		return null;
	}
}

/** A stored link made absolute: a path is joined to the deployment's address; an https URL is kept. */
export function absoluteLink(link: string | null | undefined, base: string | null): string | null {
	if (!link) return base;
	if (link.startsWith("/") && !link.startsWith("//")) return base ? `${base}${link}` : null;
	try {
		return new URL(link).protocol === "https:" ? link : null;
	} catch {
		return null;
	}
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function severityLabel(severity: AlertSeverity): string {
	const m = getMessage();
	return severity === "critical" ? m.ALERT_SEVERITY_CRITICAL : severity === "warning" ? m.ALERT_SEVERITY_WARNING : m.ALERT_SEVERITY_INFO;
}

/** "Critical: <title>", "Resolved: <title>" or "Test: <title>". */
export function headline(message: AlertMessage): string {
	const m = getMessage();
	if (message.action === "test") return m.ALERT_NOTIFY_TEST_PREFIX(message.title);
	if (message.action === "resolve") return m.ALERT_NOTIFY_RESOLVED_PREFIX(message.title);
	// SHIELD: the follow-up's title is already what it says ("Investigation ready").
	if (message.action === "investigation") return message.title;
	// SHIELD: incidents.
	if (message.action === "incident_trigger") return m.INCIDENT_NOTIFY_TRIGGERED(message.title);
	if (message.action === "incident_acknowledge") return m.INCIDENT_NOTIFY_ACKNOWLEDGED(message.title, message.incident?.actorEmail || null);
	if (message.action === "incident_resolve") return m.INCIDENT_NOTIFY_RESOLVED(message.title, message.incident?.actorEmail || null);
	return `${severityLabel(message.severity)}: ${message.title}`;
}

function facts(message: AlertMessage): { title: string; value: string }[] {
	const m = getMessage();
	const list = [
		{ title: m.ALERT_FIELD_SEVERITY, value: severityLabel(message.severity) },
		{ title: m.ALERT_FIELD_KIND, value: message.kind },
		...(message.projectName ? [{ title: m.ALERT_FIELD_PROJECT, value: message.projectName }] : []),
		{ title: m.ALERT_FIELD_FIRED, value: message.firedAt },
		...(message.resolvedAt ? [{ title: m.ALERT_FIELD_RESOLVED, value: message.resolvedAt }] : []),
		...(message.occurrences > 1 ? [{ title: m.ALERT_FIELD_OCCURRENCES, value: String(message.occurrences) }] : []),
		// SHIELD: incidents.
		...(message.incident?.service ? [{ title: m.INCIDENT_FIELD_SERVICE, value: message.incident.service }] : []),
		...(message.incident && message.incident.alertCount > 1 ? [{ title: m.INCIDENT_FIELD_ALERTS, value: String(message.incident.alertCount) }] : []),
	];
	return list;
}

/** SHIELD: incidents — the signed acknowledge and resolve links, as buttons. */
function incidentButtons(message: AlertMessage): { label: string; url: string }[] {
	const m = getMessage();
	const out: { label: string; url: string }[] = [];
	if (message.incident?.acknowledgeUrl) out.push({ label: m.INCIDENT_NOTIFY_ACKNOWLEDGE, url: message.incident.acknowledgeUrl });
	if (message.incident?.resolveUrl) out.push({ label: m.INCIDENT_NOTIFY_RESOLVE, url: message.incident.resolveUrl });
	return out;
}

// ------------------------------------------------------------------ Slack

const slackEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function formatSlack(message: AlertMessage): Record<string, unknown> {
	const m = getMessage();
	const title = headline(message);
	const blocks: Record<string, unknown>[] = [
		{ type: "header", text: { type: "plain_text", text: clip(title, 150), emoji: false } },
	];
	if (message.body) blocks.push({ type: "section", text: { type: "mrkdwn", text: clip(slackEscape(message.body), 2900) } });
	blocks.push({
		type: "context",
		elements: [
			{
				type: "mrkdwn",
				text: clip(facts(message).map((f) => `*${slackEscape(f.title)}:* ${slackEscape(f.value)}`).join("  ·  "), 2900),
			},
		],
	});
	// SHIELD: incidents — acknowledge and resolve links beside "Open".
	const buttons = [...incidentButtons(message), ...(message.url ? [{ label: m.ALERT_NOTIFY_OPEN, url: message.url }] : [])];
	if (buttons.length) {
		blocks.push({
			type: "actions",
			elements: buttons.map((b) => ({ type: "button", text: { type: "plain_text", text: b.label }, url: b.url })),
		});
	}
	// `text` is what notifications and clients without blocks show.
	return { text: clip(slackEscape(title), 3000), blocks };
}

// ---------------------------------------------------------- Microsoft Teams

const TEAMS_COLOUR: Record<AlertSeverity, string> = { critical: "Attention", warning: "Warning", info: "Accent" };

/**
 * An Adaptive Card in the message envelope that both Teams Workflows
 * ("Post to a channel when a webhook request is received") and the older
 * incoming-webhook connectors accept.
 */
export function formatTeams(message: AlertMessage): Record<string, unknown> {
	const m = getMessage();
	const body: Record<string, unknown>[] = [
		{
			type: "TextBlock",
			text: clip(headline(message), 300),
			weight: "Bolder",
			size: "Medium",
			wrap: true,
			color: message.action === "resolve" ? "Good" : TEAMS_COLOUR[message.severity],
		},
	];
	if (message.body) body.push({ type: "TextBlock", text: clip(message.body, 4000), wrap: true });
	body.push({ type: "FactSet", facts: facts(message) });
	return {
		type: "message",
		attachments: [
			{
				contentType: "application/vnd.microsoft.card.adaptive",
				contentUrl: null,
				content: {
					$schema: "http://adaptivecards.io/schemas/adaptive-card.json",
					type: "AdaptiveCard",
					version: "1.4",
					body,
					...(incidentButtons(message).length || message.url
						? {
								actions: [
									// SHIELD: incidents — acknowledge and resolve links.
									...incidentButtons(message).map((b) => ({ type: "Action.OpenUrl", title: b.label, url: b.url })),
									...(message.url ? [{ type: "Action.OpenUrl", title: m.ALERT_NOTIFY_OPEN, url: message.url }] : []),
								],
							}
						: {}),
				},
			},
		],
	};
}

// ------------------------------------------------------------- PagerDuty

const PD_SEVERITY: Record<AlertSeverity, string> = { critical: "critical", warning: "warning", info: "info" };

/**
 * The PagerDuty dedup key: every notification of one alert is the same
 * incident. SHIELD: incidents — every notification of one Shield360 incident
 * is the same PagerDuty incident, whichever alert it is queued against.
 */
export const pagerDutyDedupKey = (message: Pick<AlertMessage, "alertId" | "incident">) =>
	message.incident?.id ? `shield360-incident-${message.incident.id}` : `shield360-${message.alertId}`;

/** SHIELD: incidents — the Events API action for a message. */
export function pagerDutyAction(message: Pick<AlertMessage, "action">): "trigger" | "acknowledge" | "resolve" {
	if (message.action === "resolve" || message.action === "incident_resolve") return "resolve";
	if (message.action === "incident_acknowledge") return "acknowledge";
	return "trigger";
}

/** A PagerDuty Events API v2 event. A resolve (SHIELD: or acknowledge) carries only what PagerDuty reads for one. */
export function formatPagerDuty(message: AlertMessage, routingKey: string, action: "trigger" | "acknowledge" | "resolve" = pagerDutyAction(message)): Record<string, unknown> {
	const m = getMessage();
	const dedup_key = pagerDutyDedupKey(message);
	if (action === "resolve" || action === "acknowledge") return { routing_key: routingKey, event_action: action, dedup_key };
	return {
		routing_key: routingKey,
		event_action: "trigger",
		dedup_key,
		payload: {
			summary: clip(headline(message), 1024),
			source: message.projectName ? `Shield360 / ${message.projectName}` : "Shield360",
			severity: message.action === "test" ? "info" : PD_SEVERITY[message.severity],
			timestamp: message.firedAt,
			class: message.kind,
			...(message.projectName ? { component: message.projectName } : {}),
			custom_details: {
				...(message.body ? { body: clip(message.body, 4000) } : {}),
				occurrences: message.occurrences,
				...(message.value !== null && message.value !== undefined ? { value: message.value } : {}),
				...outboundAttributes(message.attributes),
			},
		},
		client: "Shield360",
		...(message.url ? { client_url: message.url, links: [{ href: message.url, text: m.ALERT_NOTIFY_OPEN }] } : {}),
	};
}

// --------------------------------------------------------- generic webhook

export const WEBHOOK_EVENT: Record<AlertMessageAction, string> = {
	fire: "alert.fired",
	resolve: "alert.resolved",
	test: "alert.test",
	// SHIELD: never queued to webhooks today (see lib/platform/analyst/investigation/notify.ts); named for completeness.
	investigation: "alert.investigation_ready",
	// SHIELD: incidents.
	incident_trigger: "incident.triggered",
	incident_acknowledge: "incident.acknowledged",
	incident_resolve: "incident.resolved",
};

export function formatWebhook(message: AlertMessage, sentAt: Date): Record<string, unknown> {
	return {
		id: message.deliveryId,
		type: WEBHOOK_EVENT[message.action],
		createdAt: sentAt.toISOString(),
		alert: {
			id: message.alertId,
			kind: message.kind,
			severity: message.severity,
			status: message.status,
			title: message.title,
			body: message.body || null,
			url: message.url || null,
			firedAt: message.firedAt,
			resolvedAt: message.resolvedAt || null,
			occurrences: message.occurrences,
			value: message.value ?? null,
			projectId: message.projectId || null,
			projectName: message.projectName || null,
			attributes: outboundAttributes(message.attributes),
		},
		// SHIELD: incidents — the incident, without the signed links (a webhook is not a person).
		...(message.incident
			? {
					incident: {
						id: message.incident.id,
						status: message.incident.status,
						service: message.incident.service || null,
						alertCount: message.incident.alertCount,
						level: message.incident.level ?? null,
						actorEmail: message.incident.actorEmail || null,
					},
				}
			: {}),
	};
}

// ------------------------------------------------------------------ email

const htmlEscape = (text: string) =>
	text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export function formatEmail(message: AlertMessage): { subject: string; text: string; html: string } {
	const m = getMessage();
	const subject = clip(`[Shield360] ${headline(message)}`.replace(/[\r\n]+/g, " "), 200);
	const lines = [headline(message), "", ...(message.body ? [message.body, ""] : []), ...facts(message).map((f) => `${f.title}: ${f.value}`)];
	// SHIELD: incidents — acknowledge and resolve links.
	for (const b of incidentButtons(message)) lines.push("", `${b.label}: ${b.url}`);
	if (message.url) lines.push("", `${m.ALERT_NOTIFY_OPEN}: ${message.url}`);
	const rows = facts(message)
		.map((f) => `<tr><td style="padding:2px 12px 2px 0;color:#57534e">${htmlEscape(f.title)}</td><td style="padding:2px 0">${htmlEscape(f.value)}</td></tr>`)
		.join("");
	const html = [
		`<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;color:#1c1917">`,
		`<h2 style="font-size:16px;margin:0 0 8px">${htmlEscape(headline(message))}</h2>`,
		message.body ? `<p style="margin:0 0 12px;white-space:pre-wrap">${htmlEscape(message.body)}</p>` : "",
		`<table style="border-collapse:collapse;margin:0 0 12px">${rows}</table>`,
		// SHIELD: incidents — acknowledge and resolve links.
		...incidentButtons(message).map((b) => `<p style="margin:0 0 8px"><a href="${htmlEscape(b.url)}">${htmlEscape(b.label)}</a></p>`),
		message.url ? `<p style="margin:0"><a href="${htmlEscape(message.url)}">${htmlEscape(m.ALERT_NOTIFY_OPEN)}</a></p>` : "",
		`</div>`,
	].join("");
	return { subject, text: lines.join("\n"), html };
}
