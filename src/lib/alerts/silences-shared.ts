// SHIELD: types the alert-silence screens (maintenance windows, routing
// explain) share with the server. Nothing here reaches a database, the
// network or a secret, so it is safe in the browser.

export type MaintenanceWindowView = {
	id: string;
	name: string;
	reason: string;
	enabled: boolean;
	schedule: "once" | "weekly";
	startsAt: string | null;
	endsAt: string | null;
	weekdays: number[];
	startTime: string | null;
	endTime: string | null;
	timeZone: string;
	scope: "project" | "rules" | "kinds";
	ruleIds: string[];
	kinds: string[];
	notifyCritical: boolean;
	createdByEmail: string | null;
	createdAt: string;
	updatedAt: string;
	/** Whether it is on now, and when the current occurrence ends. */
	active: boolean;
	activeUntil: string | null;
	/** When it next starts, if it will. */
	nextStart: string | null;
};

export type ExplainReasonCode =
	| "disabled"
	| "kind_mismatch"
	| "not_this_rule"
	| "below_min_severity"
	| "no_channels"
	| "channels_disabled"
	| "maintenance"
	| "snoozed"
	| "flapping"
	| "cooldown"
	| "quiet_hours"
	| "matched";

export type ExplainChannel = { id: string; name: string; type: string; enabled: boolean };

export type ExplainRule = {
	ruleId: string;
	name: string;
	type: string;
	enabled: boolean;
	/** Whether the rule would route the alert at all. */
	matched: boolean;
	/** "now": sent at once; "deferred": sent when quiet hours end; "held": matched but held back; "no": not routed. */
	outcome: "now" | "deferred" | "held" | "no";
	deferredUntil: string | null;
	reasons: { code: ExplainReasonCode; message: string }[];
	channels: ExplainChannel[];
	escalation: { afterMinutes: number; repeatMinutes: number | null; channels: ExplainChannel[] } | null;
};

export type ExplainResult = {
	at: string;
	event: { alertId: string | null; kind: string; severity: "info" | "warning" | "critical"; projectId: string };
	rules: ExplainRule[];
	/** The channels that would be sent something now or once quiet hours end. */
	channelIds: string[];
};
