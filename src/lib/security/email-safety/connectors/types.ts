// SHIELD: email connectors — the shapes shared by the routes, the console and
// the provider clients. Client-safe: no server imports.
//
// An org-wide connector reads every new message in the organization's
// mailboxes (Microsoft 365 through Graph, Google Workspace through the Gmail
// API), judges it with the same engine the Outlook add-in uses
// (email-safety/analyze.ts) and keeps only what that engine keeps: the
// verdict, the reasons, masked indicators, keyed hashes of the people and
// the provider's message id. Never a body, unless the organization opted in,
// and then only masked and encrypted.

export const EMAIL_CONNECTOR_PROVIDERS = ["microsoft", "google"] as const;
export type EmailConnectorProvider = (typeof EMAIL_CONNECTOR_PROVIDERS)[number];
export const isConnectorProvider = (v: unknown): v is EmailConnectorProvider => typeof v === "string" && (EMAIL_CONNECTOR_PROVIDERS as readonly string[]).includes(v);

/** monitor: judge and alert only (read access). tag: also mark the message. quarantine: also move it out of the inbox. */
export const EMAIL_CONNECTOR_MODES = ["monitor", "tag", "quarantine"] as const;
export type EmailConnectorMode = (typeof EMAIL_CONNECTOR_MODES)[number];
export const isConnectorMode = (v: unknown): v is EmailConnectorMode => typeof v === "string" && (EMAIL_CONNECTOR_MODES as readonly string[]).includes(v);
/** Whether a mode changes mail, and so needs the write permission. */
export const modeNeedsWrite = (mode: EmailConnectorMode) => mode !== "monitor";

export const EMAIL_CONNECTOR_STATUSES = ["pending", "connected", "needs_attention", "disconnected"] as const;
export type EmailConnectorStatus = (typeof EMAIL_CONNECTOR_STATUSES)[number];

/** What needs attention, as a code; the console says each in a plain sentence (ECN_HEALTH). */
export const EMAIL_CONNECTOR_HEALTH = [
	"consent_revoked",
	"write_consent_missing",
	"subscription_expired",
	"subscription_failed",
	"rate_limited",
	"provider_unavailable",
	"no_mailboxes",
	"delegation_missing",
	"push_not_configured",
	"not_configured",
	"quarantine_not_allowed",
] as const;
export type EmailConnectorHealthCode = (typeof EMAIL_CONNECTOR_HEALTH)[number];
export type EmailConnectorHealth = { code: EmailConnectorHealthCode; at: string; mailboxes?: number };

/**
 * The exact permissions each provider is asked for, least privilege first.
 * Write access is asked for only when the organization picks a mode that
 * changes mail (tag or quarantine).
 */
export const MICROSOFT_PERMISSIONS = {
	read: [
		{ name: "Mail.Read", type: "Application", why: "read" },
		{ name: "User.ReadBasic.All", type: "Application", why: "mailboxes" },
	],
	write: [
		{ name: "Mail.ReadWrite", type: "Application", why: "write" },
		{ name: "User.ReadBasic.All", type: "Application", why: "mailboxes" },
	],
} as const;

export const GOOGLE_SCOPES = {
	read: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/admin.directory.user.readonly"],
	write: ["https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/admin.directory.user.readonly"],
} as const;

export type PermissionWhy = "read" | "write" | "mailboxes";

export type EmailConnectorView = {
	id: string;
	provider: EmailConnectorProvider;
	status: EmailConnectorStatus;
	mode: EmailConnectorMode;
	/** The Microsoft tenant id or the Google Workspace domain. */
	tenant: string | null;
	writeAccess: boolean;
	/** "shared": Shield360's app or service account; "own": the organization's own app registration or key. */
	credentials: "shared" | "own";
	health: EmailConnectorHealth[];
	mailboxes: number;
	databaseConfigId: string;
	lastSyncAt: string | null;
	lastNotificationAt: string | null;
	createdAt: string;
};

export type EmailConnectorsOverview = {
	connectors: EmailConnectorView[];
	canManage: boolean;
	quarantineAllowed: boolean;
	/** What this deployment can offer: whether Shield360's own app and service account are set up. */
	available: { microsoftShared: boolean; googleShared: boolean; googlePush: boolean };
	/** For the Google steps: the client id to authorize and the scopes, exactly. */
	google: { clientId: string | null; readScopes: readonly string[]; writeScopes: readonly string[] };
	microsoft: { readPermissions: readonly { name: string; type: string; why: PermissionWhy }[]; writePermissions: readonly { name: string; type: string; why: PermissionWhy }[] };
};

/** Actions on a kept email that a connector carries out. */
export const THREAT_ACTIONS = ["quarantine", "release", "tag", "mark_safe"] as const;
export type ThreatAction = (typeof THREAT_ACTIONS)[number];
export const isThreatAction = (v: unknown): v is ThreatAction => typeof v === "string" && (THREAT_ACTIONS as readonly string[]).includes(v);

export const CAMPAIGN_ACTIONS = ["quarantine", "release", "block_domain"] as const;
export type CampaignAction = (typeof CAMPAIGN_ACTIONS)[number];
export const isCampaignAction = (v: unknown): v is CampaignAction => typeof v === "string" && (CAMPAIGN_ACTIONS as readonly string[]).includes(v);

export const EMAIL_CONNECTORS_API = "/api/security/email-safety/connectors";
export const MICROSOFT_NOTIFICATIONS_PATH = "/api/security/email-connectors/microsoft/notifications";
export const GOOGLE_PUSH_PATH = "/api/security/email-connectors/google/push";
export const MICROSOFT_CONSENT_CALLBACK_PATH = "/api/security/email-safety/connectors/microsoft/callback";

export const CONNECTOR_LIMITS = {
	/** Mailboxes one connector watches. */
	mailboxes: 10_000,
	/** Messages judged per connector per run. */
	messagesPerRun: 500,
	/** Messages per campaign action. */
	campaignMessages: 500,
	/** Pages a fallback read follows per mailbox per run. */
	fallbackPages: 3,
	/** Attempts before a queued message is dropped. */
	queueAttempts: 5,
	/** Blocked sender domains. */
	blockedDomains: 500,
} as const;

/** The name of the folder, label and category a connector uses. */
export const QUARANTINE_NAME = "Shield360 Quarantine";
export const TAG_NAME = "Shield360: Suspicious";
