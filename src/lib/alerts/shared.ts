// Types and constants the Alerts screens share with the server. Nothing here
// reaches a database, the network or a secret, so it is safe in the browser.

export const CHANNEL_TYPES = ["email", "slack", "teams", "webhook", "pagerduty"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];
export const isChannelType = (value: unknown): value is ChannelType =>
	typeof value === "string" && (CHANNEL_TYPES as readonly string[]).includes(value);

export type AlertStatusFilter = "open" | "acknowledged" | "resolved" | "all";
export const ALERT_STATUS_FILTERS: AlertStatusFilter[] = ["open", "acknowledged", "resolved", "all"];

export type AlertView = {
	id: string;
	kind: string;
	severity: "info" | "warning" | "critical";
	status: "firing" | "resolved";
	title: string;
	body: string | null;
	link: string | null;
	ruleId: string | null;
	projectId: string | null;
	occurrences: number;
	value: number | null;
	attributes: Record<string, string | number | boolean>;
	firedAt: string;
	lastSeenAt: string;
	resolvedAt: string | null;
	acknowledgedAt: string | null;
	acknowledgedByEmail: string | null;
	/** SHIELD: alert silences. When the acknowledgement lapses, and whether a rise in severity keeps it. */
	acknowledgedUntil?: string | null;
	acknowledgedSticky?: boolean;
	snoozedUntil?: string | null;
	snoozedByEmail?: string | null;
	/** A maintenance window held back a notification of it. */
	inMaintenance?: boolean;
	/** Its rule is flapping, so notifications are held back. */
	flapping?: boolean;
	escalatedAt?: string | null;
	/** offInDemo: skipped because this is the demo organisation, which never sends. */
	deliveries: { sent: number; pending: number; failed: number; offInDemo?: number };
};

export type RuleView = {
	id: string;
	name: string;
	type: string;
	params: Record<string, unknown>;
	severity: "info" | "warning" | "critical";
	enabled: boolean;
	channelIds: string[];
	cooldownMinutes: number;
	quietHours: { start: string; end: string; timeZone: string } | null;
	lastEvaluatedAt: string | null;
	lastValue: number | null;
	lastError: string | null;
	lastNotifiedAt: string | null;
	/** SHIELD: hysteresis, flap detection and escalation. */
	fireAfter?: number;
	resolveAfter?: number;
	flapThreshold?: number | null;
	flapWindowMinutes?: number;
	flapping?: boolean;
	escalateAfterMinutes?: number | null;
	escalationChannelIds?: string[];
	escalationRepeatMinutes?: number | null;
	firing: boolean;
	createdAt: string;
	updatedAt: string;
};

export type ChannelView = {
	id: string;
	name: string;
	type: ChannelType;
	enabled: boolean;
	recipients?: string[];
	/** Slack or Teams through the connected app: the workspace or team, and the channel picked. */
	app?: { connectionId: string; channelId: string; channelName: string };
	/** A masked form of what is stored; the stored value itself is never returned. */
	secretHint: string | null;
	hasSecret: boolean;
	lastTestedAt: string | null;
	lastTestOk: boolean | null;
	lastTestError: string | null;
	createdAt: string;
	updatedAt: string;
};

export type AlertsMeta = {
	canManage: boolean;
	email: { available: boolean; transport: "ses" | "smtp" | null; reason: string | null };
	/** Whether this deployment has a Slack app to install ("Add to Slack"). */
	slackApp: boolean;
	/** Whether this deployment runs the Shield360 bot for Microsoft Teams. */
	teamsBot: boolean;
	ruleTypes: { type: string; kind: string | null; defaultSeverity: string; defaults: Record<string, unknown> }[];
	kinds: { kind: string; source: "rule" | "event"; defaultSeverity: string; description: string }[];
	/** SHIELD: span rule starting points for the rule form. */
	templates?: AlertRuleTemplate[];
};

/** SHIELD: a starting point for a new rule; nothing runs until it is saved. */
export type AlertRuleTemplate = {
	id: string;
	name: string;
	description: string;
	type: string;
	severity: "info" | "warning" | "critical";
	cooldownMinutes: number;
	params: Record<string, unknown>;
};

/** A chat workspace the organisation connected. Its token is never part of it. */
export type ConnectionView = {
	id: string;
	provider: "slack" | "teams";
	name: string;
	externalId: string;
	createdAt: string;
	/** Alert channels posting through it. */
	channels: number;
};

export type AlertsOverviewSection = {
	open: number;
	critical: number;
	latest: {
		id: string;
		title: string;
		severity: "info" | "warning" | "critical";
		status: "firing" | "resolved";
		firedAt: string;
		link: string | null;
	}[];
};
