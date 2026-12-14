// SHIELD: Shield360 Bot Check — a proof-of-work alternative to a CAPTCHA.
//
// A page embeds /bot-check/widget.js with a public site key. The widget asks
// GET /api/bot-check/challenge for a signed proof-of-work challenge, solves it
// and puts the result in a hidden form field. The site's server sends that
// field and its secret to POST /api/bot-check/siteverify (the same shape as
// Cloudflare's siteverify), which answers once for each token.
//
// Limits, codes and row shapes shared by the routes, the library and the
// console; nothing here reads a database or a secret.

export const BOT_CHECK_VERDICTS = ["human", "verified_agent", "signed_in", "likely_bot", "unknown"] as const;
export type BotCheckVerdict = (typeof BOT_CHECK_VERDICTS)[number];

/** enforce (the default) fails a likely bot; observe reports the verdict and leaves the decision to the site. */
export const BOT_CHECK_MODES = ["observe", "enforce"] as const;
export type BotCheckMode = (typeof BOT_CHECK_MODES)[number];

export const BOT_CHECK_PUBLIC_PREFIX = "s360ck_pub_";
export const BOT_CHECK_SECRET_PREFIX = "s360ck_sec_";
export const BOT_CHECK_RESPONSE_FIELD = "s360-bot-check-response";

/**
 * A scope: one tenant of a platform that serves many from one site key, such as
 * an environment id. Letters, digits, "_", "-" and ".", starting with a letter
 * or digit, up to BOT_CHECK_LIMITS.scope characters.
 */
const SCOPE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
export const isScope = (value: unknown): value is string => typeof value === "string" && SCOPE.test(value);

/**
 * Cloudflare's codes, then the two only Shield360 answers. Callers read
 * internal-error, bad-request and the two secret codes as "could not judge", so
 * a rate limit answers internal-error too, with status 429.
 */
export const BOT_CHECK_ERRORS = {
	missingSecret: "missing-input-secret",
	invalidSecret: "invalid-input-secret",
	missingResponse: "missing-input-response",
	invalidResponse: "invalid-input-response",
	badRequest: "bad-request",
	duplicate: "timeout-or-duplicate",
	internal: "internal-error",
	hostname: "hostname-not-allowed",
	bot: "bot-detected",
} as const;

/** Signals that make a verdict likely_bot. Each is a code: no value is ever kept with it. */
export const BOT_CHECK_BOT_SIGNALS = ["automation_user_agent", "denied_address", "high_rate", "repeated_failures", "invalid_passport", "agent_not_allowed", "client_automation"] as const;
export type BotCheckBotSignal = (typeof BOT_CHECK_BOT_SIGNALS)[number];
/** Recorded for the site owner, never decides a verdict: phones change address mid-visit. */
export const BOT_CHECK_NOTE_SIGNALS = ["address_changed", "unproven_host"] as const;
export type BotCheckSignal = BotCheckBotSignal | (typeof BOT_CHECK_NOTE_SIGNALS)[number];

export const BOT_CHECK_LIMITS = {
	/** The longest `email` siteverify reads; anything past it is cut, so a longer one reads as invalid. */
	emailChars: 320,
	/** How long a challenge, and so a token, lives. */
	challengeSeconds: 300,
	/** PBKDF2 rounds per attempt; about a second of a laptop's time with the prefix below. */
	defaultCost: 10_000,
	/** One matching byte in the derived key: 256 attempts on average. */
	keyPrefix: "00",
	/** Challenges a minute from one address, across sites. */
	addressPerMinute: 300,
	/** The same for every caller together when no address can be believed. */
	sharedPerMinute: 6_000,
	/** Challenges a minute from one address to one site before it counts as high_rate. */
	sitePerMinute: 30,
	/**
	 * siteverify calls a minute that do not authenticate (no body, a missing or
	 * wrong secret), from one address. Past it the address is refused for the
	 * rest of the minute, before any secret is looked up.
	 */
	verifyUnauthenticatedPerMinute: 300,
	/** siteverify calls a minute with one site's secret, from any address. */
	verifyPerSitePerMinute: 6_000,
	/** The same for a site with high volume turned on: a platform verifying for many tenants. */
	verifyHighVolumePerSitePerMinute: 30_000,
	/** Failed checks of one visitor on one site, in the window, before repeated_failures. */
	failures: 5,
	failureWindowMinutes: 10,
	/** Characters of a scope: a tenant id a platform sends with each check. */
	scope: 64,
	bodyBytes: 16 * 1024,
	/** The most a token may be: callers drop anything longer. */
	responseChars: 2048,
	/** Characters of an agent's name a token carries, which is what keeps it under the limit above. */
	agentName: 64,
	name: 120,
	hostnames: 50,
	hostname: 253,
	pageSize: 50,
	/** Events older than this are deleted by the daily job. */
	retentionDays: 30,
	summaryHours: 24,
} as const;

export type BotCheckSiteRow = {
	id: string;
	name: string;
	publicKey: string;
	/** The secret's last four characters. */
	secretHint: string;
	hostnames: string[];
	mode: BotCheckMode;
	allowSandboxed: boolean;
	/** siteverify allows this site the higher per-site ceiling. */
	highVolume: boolean;
	createdAt: string;
	secretRotatedAt: string | null;
	/** Checks in the last 24 hours. */
	checks: number;
};

export type BotCheckEventRow = {
	id: string;
	createdAt: string;
	success: boolean;
	verdict: BotCheckVerdict;
	errorCodes: string[];
	signals: string[];
	hostname: string;
	agent: string | null;
	/** The platform's tenant the check was for, when the page gave one. */
	scope: string | null;
};

export type BotCheckSummary = { checks: number; failed: number; likelyBots: number; agents: number };
