// SHIELD: email safety — the shapes shared by the Outlook add-in's routes,
// the console and (later) the mail connectors.
//
// An email is judged in two halves. Deterministic checks come first: links
// (where they really go, lookalikes, raw addresses, redirects, shorteners,
// domain age, reputation, the landing page when expansion is on), account
// takeover lures (OAuth consent, device codes, fake MFA and password resets),
// attachments, sender authentication and mismatches, and social-engineering
// language as supporting evidence. Then the AI assist explains the tactic.
// The model is advisory: it can raise a verdict by one step when the checks
// already found something, never lower one (see verdict.ts).
//
// Kept free of server imports so screens can use it too.

export const EMAIL_VERDICTS = ["safe", "suspicious", "likely_social_engineering"] as const;
export type EmailVerdict = (typeof EMAIL_VERDICTS)[number];
export const isEmailVerdict = (v: unknown): v is EmailVerdict => typeof v === "string" && (EMAIL_VERDICTS as readonly string[]).includes(v);

export const LINK_STATUSES = ["safe", "suspicious", "malicious", "unchecked"] as const;
export type LinkStatus = (typeof LINK_STATUSES)[number];

export const SEVERITIES = ["info", "low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_RANK: Record<Severity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** The one thing a person should do about a finding. */
export const SIGNAL_ACTIONS = ["dont_click", "dont_open", "verify_by_phone", "report", "dont_reply", "none"] as const;
export type SignalAction = (typeof SIGNAL_ACTIONS)[number];

export const SIGNAL_CODES = [
	// links
	"link_text_mismatch",
	"link_script_scheme",
	"link_file_scheme",
	"link_raw_ip",
	"link_userinfo",
	"link_punycode",
	"link_homoglyph",
	"link_lookalike",
	"link_brand_in_subdomain",
	"link_many_subdomains",
	"link_shortener",
	"link_open_redirect",
	"link_risky_tld",
	"link_new_domain",
	"link_reputation",
	"link_redirects_elsewhere",
	"link_credential_page",
	"link_insecure_login",
	// account takeover lures
	"oauth_consent_phish",
	"device_code_lure",
	"mfa_fatigue_lure",
	"password_reset_lure",
	"shared_document_lure",
	"qr_code_lure",
	"calendar_lure",
	// attachments
	"attachment_executable",
	"attachment_html",
	"attachment_html_smuggling",
	"attachment_macro",
	"attachment_encrypted_archive",
	"attachment_disk_image",
	"attachment_double_extension",
	"attachment_rtlo",
	"attachment_reputation",
	// sender
	"auth_dmarc_fail",
	"auth_spf_fail",
	"auth_dkim_fail",
	"auth_missing",
	"own_domain_spoof",
	"display_name_address",
	"display_name_brand",
	"reply_to_mismatch",
	"return_path_mismatch",
	"sender_lookalike",
	"first_time_sender",
	"freemail_authority",
	// SHIELD: email connectors — a domain the organization blocked.
	"sender_blocked",
	// language (supporting evidence)
	"urgency_language",
	"authority_language",
	"secrecy_language",
	"payment_change_request",
	"gift_card_request",
	"credential_request",
	"prompt_injection_text",
] as const;
export type SignalCode = (typeof SIGNAL_CODES)[number];

/** One finding, in a plain sentence, with its one action. */
export type Signal = {
	code: SignalCode;
	severity: Severity;
	/** Weight toward the score (0-100 overall). */
	points: number;
	/** The sentence a person reads. Built from hosts, brands and numbers only, never the email's text. */
	text: string;
	action: SignalAction;
	/** The link it is about (index into links), if any. */
	link?: number;
};

export type LinkSource = "body" | "attachment" | "qr";

/** A link as the add-in or a connector found it. */
export type LinkInput = { href: string; text?: string; source?: LinkSource };

export type AttachmentInput = {
	name: string;
	contentType?: string;
	size?: number;
	inline?: boolean;
	/** What the add-in could read inside it, where it could. */
	flags?: { macro?: boolean; encrypted?: boolean; htmlSmuggling?: boolean };
	/** Hex SHA-256 of the content, where it was read. */
	sha256?: string;
};

/**
 * One email, as sent for analysis. Body and subject are already masked by
 * the sender (sensitive values replaced) and are processed in memory only.
 */
export type EmailInput = {
	from: { name: string; address: string };
	replyTo: string[];
	returnPath?: string;
	/** The Authentication-Results (and ARC-Authentication-Results) header values, nothing else. */
	authenticationResults?: string[];
	receivedSpf?: string;
	subject: string;
	body: string;
	links: LinkInput[];
	attachments: AttachmentInput[];
	internetMessageId?: string;
	isCalendarInvite?: boolean;
	/** How many images the body or attachments hold, for QR-code lures. */
	imageCount?: number;
};

export type LinkResult = {
	index: number;
	/** Scheme, host and path only: never the query or fragment. */
	display: string;
	host: string;
	domain: string;
	source: LinkSource;
	status: LinkStatus;
	/** Why, in one sentence: the most serious finding, or why it could not be checked. */
	reason: string;
	action: SignalAction;
	finalHost?: string;
	ageDays?: number;
	/** The domain the link's text shows, when it is an address. */
	shown?: string;
	checks: { reputation: boolean; age: boolean; expansion: boolean };
};

export const EMAIL_TACTICS = [
	"bec",
	"invoice_fraud",
	"ceo_fraud",
	"credential_phish",
	"malware_delivery",
	"oauth_consent",
	"device_code",
	"mfa_fatigue",
	"ai_generated_pretext",
	"scam",
	"none",
] as const;
export type EmailTactic = (typeof EMAIL_TACTICS)[number];
export const isEmailTactic = (v: unknown): v is EmailTactic => typeof v === "string" && (EMAIL_TACTICS as readonly string[]).includes(v);

export type AiAssist =
	| { status: "ok"; tactic: EmailTactic; confidence: number; explanation: string; provider: string; model: string }
	| { status: "unavailable"; reason: string }
	| { status: "off" };

export type EmailAnalysis = {
	verdict: EmailVerdict;
	score: number;
	/** The most dangerous finding in one sentence. */
	headline: string;
	signals: Signal[];
	links: LinkResult[];
	ai: AiAssist;
	/** True when the AI moved the verdict up a step. */
	aiRaised: boolean;
	analyzedAt: string;
};

/** What one link check returns (the "Check a link" box). */
export type LinkCheck = { link: LinkResult; signals: Signal[]; analyzedAt: string };

// ---------------------------------------------------------------- stored

export const THREAT_SOURCES = ["addin_check", "addin_report", "link_check", "connector"] as const;
export type ThreatSource = (typeof THREAT_SOURCES)[number];

export const THREAT_STATUSES = ["open", "reported", "quarantined", "released", "marked_safe", "resolved"] as const;
export type ThreatStatus = (typeof THREAT_STATUSES)[number];

export type StoredReason = { code: SignalCode; severity: Severity; text: string; action: SignalAction };
export type StoredIndicators = { hosts: string[]; hashes: string[]; lookalikeOf: string[]; /** SHIELD: email connectors — the sender's registrable domain, for blocking a campaign's sender. */ senderDomain?: string };

export type EmailThreatView = {
	id: string;
	source: ThreatSource;
	verdict: EmailVerdict;
	score: number;
	headline: string;
	reasons: StoredReason[];
	indicators: StoredIndicators;
	tactic: string | null;
	aiConfidence: number | null;
	status: ThreatStatus;
	campaignKey: string | null;
	/** A pseudonym of who received it ("3f9a1c"), never the address. */
	recipient: string | null;
	caseId: string | null;
	createdAt: string;
};

export type EmailCampaign = {
	key: string;
	label: string;
	verdict: EmailVerdict;
	emails: number;
	recipients: number;
	firstAt: string;
	lastAt: string;
	hosts: string[];
	tactic: string | null;
};

export type EmailIssue = {
	id: string;
	severity: Severity;
	/** A plain sentence. */
	text: string;
	/** The one next action. */
	action: "block_domain" | "review" | "train" | "mark_safe" | "release";
	threatId?: string;
	domain?: string;
};

export type TrainingHint = { recipient: string; emails: number; tactics: string[]; text: string };

export type EmailThreatsOverview = {
	summary: { reported: number; detected: number; likely: number; quarantined: number; campaigns: number; days: number };
	issues: EmailIssue[];
	threats: EmailThreatView[];
	campaigns: EmailCampaign[];
	training: TrainingHint[];
	settings: EmailSafetySettingsView;
	canManage: boolean;
};

export type EmailSafetySettingsView = {
	aiAssist: boolean;
	linkExpansion: boolean;
	domainAgeLookups: boolean;
	storeDetails: boolean;
	protectedDomains: string[];
	approvedOauthAppIds: string[];
	/** SHIELD: email connectors — the organization's opt-in to quarantine by a connector. */
	quarantineAllowed: boolean;
	/** SHIELD: email connectors — keep a flagged email's masked body, encrypted. */
	storeBodies: boolean;
	/** SHIELD: email connectors — sender domains blocked on arrival. */
	blockedSenderDomains: string[];
};

export const EMAIL_SAFETY_LIMITS = {
	bodyChars: 20_000,
	subjectChars: 500,
	links: 60,
	attachments: 30,
	hrefChars: 2_048,
	linkTextChars: 300,
	protectedDomains: 200,
	oauthAppIds: 100,
	headerValues: 10,
	headerChars: 4_000,
	/** What the model is shown of the body, after neutralising. */
	modelBodyChars: 4_000,
} as const;

export const EMAIL_THREATS_API = "/api/security/email-threats";
export const EMAIL_THREATS_PATH = "/security/email-threats";
/** One kept email on the Email safety screen, down to its raw record. */
export const emailThreatHref = (id: string) => `${EMAIL_THREATS_PATH}?id=${encodeURIComponent(id)}`;
/** The kept email a case's evidence ref names (`email-threat:<id>`), or null. */
export function emailThreatFromRef(ref: string): string | null {
	const m = /^email-threat:([A-Za-z0-9_-]{1,64})$/.exec(ref);
	return m ? m[1] : null;
}

// ---------------------------------------------------------------- extension points

/**
 * What the AI Defense command center reads to show email findings. The
 * command center adds this provider later; nothing here depends on it.
 */
export interface EmailFindingsProvider {
	readonly key: "email";
	summary(databaseConfigId: string, days: number): Promise<EmailThreatsOverview["summary"]>;
	topIssues(databaseConfigId: string, limit: number): Promise<EmailIssue[]>;
}

/**
 * What the behavior engine will supply once it learns sender baselines. The
 * default (baseline.ts) uses the senders this environment has seen and the
 * organization's own and protected domains.
 */
export interface SenderBaselineProvider {
	/** How often this sender (by keyed hash) has written to the environment before. */
	senderHistory(databaseConfigId: string, senderHash: string): Promise<{ firstSeenAt: Date | null; messages: number }>;
	/** Domains the organization often corresponds with, for lookalike checks. */
	frequentDomains(organisationId: string, databaseConfigId: string): Promise<string[]>;
}
