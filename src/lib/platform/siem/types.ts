// SIEM and security-tool export: the shapes shared by the exporter, the API
// routes and the settings screen. Nothing here imports Node modules, so the
// client can use the same lists the server validates against.

/** What a destination can be asked to send. */
export const SIEM_CATEGORIES = [
	"data_protection",
	"audit",
	"authentication",
	"shadow_ai",
	"agent_gateway",
	// SHIELD: activity provenance — every action an AI agent took.
	"agent_activity",
	// SHIELD: interaction records — every prompt submitted to an AI site.
	"ai_interaction",
	// SHIELD: NVIDIA OpenShell — what agent sandboxes' policies allowed and denied.
	"agent_sandbox",
] as const;
export type SiemCategory = (typeof SIEM_CATEGORIES)[number];

export const isSiemCategory = (value: unknown): value is SiemCategory =>
	typeof value === "string" && (SIEM_CATEGORIES as readonly string[]).includes(value);

/** Where events can go. */
export const SIEM_DESTINATION_TYPES = [
	"splunk_hec",
	"sentinel",
	"datadog",
	"elastic",
	"webhook",
	"s3",
	"syslog",
	// SHIELD: Wazuh — the manager API's event ingest.
	"wazuh",
] as const;
export type SiemDestinationType = (typeof SIEM_DESTINATION_TYPES)[number];

export const isSiemDestinationType = (value: unknown): value is SiemDestinationType =>
	typeof value === "string" && (SIEM_DESTINATION_TYPES as readonly string[]).includes(value);

export type SiemScope = "organisation" | "project";

export type SiemSeverity = "informational" | "low" | "medium" | "high";

/**
 * One Shield360 security event, normalised. `ocsf` is the event as the Open
 * Cybersecurity Schema Framework describes it, and is what most destinations
 * receive; the envelope around it is what the exporter needs to route, key
 * and summarise it.
 *
 * Never carries prompt text, a detected value or a secret: guard findings are
 * the masked form and keyed fingerprint the product already stores.
 */
export type SecurityEvent = {
	/** Stable across retries and re-exports, so a SIEM can deduplicate. */
	id: string;
	category: SiemCategory | "test";
	/** e.g. `guard.blocked`, `auth.sign_in.failed`, `agent_gateway.denied`. */
	kind: string;
	/** When it happened, ISO 8601. */
	time: string;
	severity: SiemSeverity;
	/** One line a person can read in a SIEM's event list. */
	summary: string;
	organisationId: string;
	projectId?: string;
	databaseConfigId?: string;
	environment?: string;
	/** The computer, where there is one. */
	host?: string;
	/** The person or principal, where there is one. */
	user?: string;
	ocsf: OcsfEvent;
};

/** An OCSF event object. Loosely typed: the mappers own its shape. */
export type OcsfEvent = {
	class_uid: number;
	class_name: string;
	category_uid: number;
	category_name: string;
	activity_id: number;
	activity_name: string;
	type_uid: number;
	type_name: string;
	time: number;
	severity_id: number;
	severity: string;
	message: string;
	metadata: Record<string, unknown>;
	[key: string]: unknown;
};

/** Delivery health, as the settings screen shows it. */
export type SiemHealth = {
	status: "paused" | "pending" | "healthy" | "lagging" | "failing";
	lastSuccessAt: string | null;
	lastAttemptAt: string | null;
	lastError: string | null;
	lastErrorAt: string | null;
	lagSeconds: number | null;
	eventsSent24h: number;
	consecutiveFailures: number;
	nextAttemptAt: string | null;
};

/** A destination as the API returns it: settings, never secrets. */
export type SiemDestinationView = {
	id: string;
	name: string;
	type: SiemDestinationType;
	scope: SiemScope;
	projectId: string | null;
	settings: Record<string, unknown>;
	/** Which secrets are stored, masked. The values never leave the server. */
	credentials: Record<string, string>;
	categories: SiemCategory[];
	paused: boolean;
	startFrom: string;
	createdAt: string;
	updatedAt: string;
	health: SiemHealth;
};

/** How a secret is shown once it is stored. */
export const MASKED_SECRET = "••••••••";

/** Lag beyond which a delivering destination is shown as behind. */
export const LAGGING_AFTER_SECONDS = 15 * 60;
