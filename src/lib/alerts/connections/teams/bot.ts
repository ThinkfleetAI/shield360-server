import { createPublicKey, verify, type JsonWebKey } from "crypto";
import getMessage from "@/constants/messages";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { safeFetch, SourceResponseError, SsrfError, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";

// The Shield360 bot for Microsoft Teams, through the Bot Framework.
//
// Microsoft does not let an app post to a Teams channel as itself with a
// sign-in alone; a bot installed in the team can. So Shield360 registers one
// bot (an Azure Bot resource). An organisation uploads the Teams app package,
// adds the bot to a team, and links that team to its organisation with a
// short code (activity.ts). Alerts are then posted by the bot to the channel
// picked for each alert channel.
//
// Two directions, each authenticated:
//   in   Teams calls /api/alerting/teams/messages with a JWT signed by the
//        Bot Framework. It is verified here against Microsoft's published keys:
//        signature, issuer, audience (this bot), lifetime, the key's
//        endorsement for Teams, and the serviceUrl the token was issued for.
//   out  Shield360 calls the Bot Connector at the activity's serviceUrl with an
//        app token from Microsoft Entra, and only ever at a Microsoft host.

export type TeamsBot = { appId: string; appPassword: string; tenantId: string | null };

/** The bot this deployment runs, or null when none is configured. */
export function teamsBot(env: Record<string, string | undefined> = process.env): TeamsBot | null {
	const appId = env.TEAMS_BOT_APP_ID?.trim();
	const appPassword = env.TEAMS_BOT_APP_PASSWORD?.trim();
	if (!appId || !appPassword || !appBaseUrl(env)) return null;
	// A single-tenant Azure Bot takes its tokens from its own tenant; a
	// multi-tenant one (the older kind) from botframework.com.
	return { appId, appPassword, tenantId: env.TEAMS_BOT_TENANT_ID?.trim() || null };
}

export type BotDeps = { fetchImpl?: typeof fetch; lookup?: LookupFn; now?: () => number };

const TIMEOUT_MS = 10_000;

/** Bot Connector hosts: Teams gives a serviceUrl on one of these, and nothing else is called. */
const SERVICE_HOSTS = [
	/^smba\.trafficmanager\.net$/,
	/^[a-z0-9-]+\.botframework\.com$/,
	/^([a-z0-9-]+\.)*teams\.microsoft\.(com|us)$/,
	/^([a-z0-9-]+\.)*botframework\.azure\.us$/,
];

/** The serviceUrl, normalised, if it is a Bot Connector address; otherwise null. */
export function checkServiceUrl(raw: unknown): string | null {
	if (typeof raw !== "string" || raw.length > 300) return null;
	try {
		const url = new URL(raw);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
		if (!SERVICE_HOSTS.some((re) => re.test(url.hostname.toLowerCase()))) return null;
		return `${url.origin}${url.pathname.replace(/\/+$/, "")}/`;
	} catch {
		return null;
	}
}

async function call<T>(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, deps: BotDeps, redact: string[] = []): Promise<T> {
	const result = await safeFetch<T>(url, {
		method: init.method || "GET",
		headers: { "User-Agent": "Shield360-Alerts/1.0", ...(init.headers || {}) },
		body: init.body,
		timeoutMs: TIMEOUT_MS,
		redactValues: redact.filter(Boolean),
		fetchImpl: deps.fetchImpl,
		lookup: deps.lookup,
	});
	return (result && typeof result === "object" ? result : {}) as T;
}

// --------------------------------------------------------- outgoing token

const tokenCache = new Map<string, { token: string; until: number }>();

/** An app token for the Bot Connector, reused until shortly before it expires. */
export async function botToken(bot: TeamsBot, deps: BotDeps = {}): Promise<string> {
	const now = deps.now ? deps.now() : Date.now();
	const cached = tokenCache.get(bot.appId);
	if (cached && cached.until > now) return cached.token;
	const authority = encodeURIComponent(bot.tenantId || "botframework.com");
	const result = await call<{ access_token?: string; expires_in?: number }>(
		`https://login.microsoftonline.com/${authority}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "client_credentials",
				client_id: bot.appId,
				client_secret: bot.appPassword,
				scope: "https://api.botframework.com/.default",
			}).toString(),
		},
		deps,
		[bot.appPassword]
	);
	if (!result.access_token) throw new Error("Microsoft issued no bot token.");
	const lifetime = Math.max(60, Number(result.expires_in) || 3600);
	tokenCache.set(bot.appId, { token: result.access_token, until: now + (lifetime - 300) * 1000 });
	return result.access_token;
}

/** For tests. */
export function resetBotTokenCache(): void {
	tokenCache.clear();
	keyCache = null;
}

// ------------------------------------------------------- incoming requests

export const BOT_FRAMEWORK_ISSUER = "https://api.botframework.com";
const OPENID_CONFIG = "https://login.botframework.com/v1/.well-known/openidconfiguration";
const KEY_HOST = /^login\.botframework\.com$/;
const CLOCK_SKEW_S = 300;
const KEYS_TTL_MS = 24 * 3600 * 1000;
const KEYS_REFRESH_MIN_MS = 5 * 60 * 1000;

type SigningKey = JsonWebKey & { kid?: string; endorsements?: string[] };
let keyCache: { keys: SigningKey[]; at: number } | null = null;

async function signingKeys(deps: BotDeps, force = false): Promise<SigningKey[]> {
	const now = deps.now ? deps.now() : Date.now();
	if (keyCache && !force && now - keyCache.at < KEYS_TTL_MS) return keyCache.keys;
	if (keyCache && force && now - keyCache.at < KEYS_REFRESH_MIN_MS) return keyCache.keys;
	const config = await call<{ jwks_uri?: string }>(OPENID_CONFIG, {}, deps);
	const jwksUri = typeof config.jwks_uri === "string" ? new URL(config.jwks_uri) : null;
	if (!jwksUri || jwksUri.protocol !== "https:" || !KEY_HOST.test(jwksUri.hostname)) throw new Error("Unexpected Bot Framework key location.");
	const jwks = await call<{ keys?: SigningKey[] }>(jwksUri.toString(), {}, deps);
	keyCache = { keys: Array.isArray(jwks.keys) ? jwks.keys : [], at: now };
	return keyCache.keys;
}

const decodePart = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

export class BotAuthError extends Error {}

/**
 * Checks the Authorization header of a request from the Bot Framework. Returns
 * nothing when it is good; throws BotAuthError otherwise.
 */
export async function verifyBotRequest(
	authorization: string | null,
	bot: TeamsBot,
	activity: { channelId?: unknown; serviceUrl?: unknown },
	deps: BotDeps = {}
): Promise<void> {
	const match = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(authorization || "");
	if (!match) throw new BotAuthError("missing token");
	const [, headerPart, payloadPart, signaturePart] = match;
	let header: Record<string, unknown>;
	let claims: Record<string, unknown>;
	try {
		header = decodePart(headerPart);
		claims = decodePart(payloadPart);
	} catch {
		throw new BotAuthError("malformed token");
	}
	if (header.alg !== "RS256" || typeof header.kid !== "string") throw new BotAuthError("unexpected algorithm");

	let key = (await signingKeys(deps)).find((k) => k.kid === header.kid);
	if (!key) key = (await signingKeys(deps, true)).find((k) => k.kid === header.kid);
	if (!key) throw new BotAuthError("unknown signing key");
	// A key is endorsed for the channels it may sign for.
	if (Array.isArray(key.endorsements) && !key.endorsements.includes(String(activity.channelId || ""))) throw new BotAuthError("key not endorsed for this channel");

	const { kid: _kid, endorsements: _endorsements, ...jwk } = key;
	void _kid;
	void _endorsements;
	const ok = verify(
		"RSA-SHA256",
		Buffer.from(`${headerPart}.${payloadPart}`),
		createPublicKey({ key: jwk as JsonWebKey, format: "jwk" }),
		Buffer.from(signaturePart, "base64url")
	);
	if (!ok) throw new BotAuthError("bad signature");

	const now = Math.floor((deps.now ? deps.now() : Date.now()) / 1000);
	if (claims.iss !== BOT_FRAMEWORK_ISSUER) throw new BotAuthError("wrong issuer");
	const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
	if (!audience.includes(bot.appId)) throw new BotAuthError("wrong audience");
	if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S < now) throw new BotAuthError("expired");
	if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_S > now) throw new BotAuthError("not yet valid");
	// The token names the serviceUrl it was issued for; the activity must match.
	if (claims.serviceUrl !== undefined && claims.serviceUrl !== activity.serviceUrl) throw new BotAuthError("serviceUrl mismatch");
}

// ---------------------------------------------------------- the connector

async function connector<T>(bot: TeamsBot, serviceUrl: string, path: string, init: { method?: string; json?: unknown }, deps: BotDeps): Promise<T> {
	const base = checkServiceUrl(serviceUrl);
	if (!base) throw new SsrfError("Not a Bot Connector address.");
	const token = await botToken(bot, deps);
	return call<T>(
		`${base}${path.replace(/^\//, "")}`,
		{
			method: init.method,
			headers: { Authorization: `Bearer ${token}`, ...(init.json !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
			body: init.json !== undefined ? JSON.stringify(init.json) : undefined,
		},
		deps,
		[token]
	);
}

/** Replies in the conversation an activity came from. Best effort. */
export async function replyToActivity(bot: TeamsBot, activity: { serviceUrl: string; conversationId: string; activityId?: string }, text: string, deps: BotDeps = {}) {
	await connector(
		bot,
		activity.serviceUrl,
		`v3/conversations/${encodeURIComponent(activity.conversationId)}/activities${activity.activityId ? `/${encodeURIComponent(activity.activityId)}` : ""}`,
		{ method: "POST", json: { type: "message", text, textFormat: "plain" } },
		deps
	).catch(() => undefined);
}

/**
 * SHIELD: one member of a conversation as the Bot Connector describes them —
 * used to match whoever clicked an approval card to a Shield360 account.
 */
export async function teamsMember(
	bot: TeamsBot,
	serviceUrl: string,
	conversationId: string,
	memberId: string,
	deps: BotDeps = {}
): Promise<{ email: string | null; aadObjectId: string | null } | null> {
	if (!conversationId || !memberId || conversationId.length > 300 || memberId.length > 300) return null;
	const result = await connector<{ email?: string; userPrincipalName?: string; aadObjectId?: string }>(
		bot,
		serviceUrl,
		`v3/conversations/${encodeURIComponent(conversationId)}/members/${encodeURIComponent(memberId)}`,
		{},
		deps
	).catch(() => null);
	if (!result) return null;
	const email = [result.email, result.userPrincipalName].find((v) => typeof v === "string" && v.includes("@")) || null;
	return { email: email ? email.toLowerCase() : null, aadObjectId: typeof result.aadObjectId === "string" ? result.aadObjectId : null };
}

export type TeamsChannel = { id: string; name: string };

/** A team's channels. The General channel has no name of its own. */
export async function listTeamChannels(bot: TeamsBot, serviceUrl: string, teamId: string, deps: BotDeps = {}): Promise<TeamsChannel[]> {
	const result = await connector<{ conversations?: { id?: string; name?: string | null }[] }>(bot, serviceUrl, `v3/teams/${encodeURIComponent(teamId)}/conversations`, {}, deps);
	const general = getMessage().ALERT_TEAMS_GENERAL_CHANNEL;
	return (result.conversations || [])
		.filter((c): c is { id: string; name?: string | null } => typeof c.id === "string" && TEAMS_CHANNEL_ID.test(c.id))
		.map((c) => ({ id: c.id, name: (c.name || general).slice(0, 120) }))
		.sort((a, b) => (a.name === general ? -1 : b.name === general ? 1 : a.name.localeCompare(b.name)));
}

/** The team's name, or null when the connector will not say. */
export async function teamName(bot: TeamsBot, serviceUrl: string, teamId: string, deps: BotDeps = {}): Promise<string | null> {
	const result = await connector<{ name?: string }>(bot, serviceUrl, `v3/teams/${encodeURIComponent(teamId)}`, {}, deps).catch(() => ({}) as { name?: string });
	return typeof result.name === "string" && result.name ? result.name.slice(0, 200) : null;
}

/** Teams channel (conversation) ids: 19:…@thread.tacv2 or @thread.skype. */
export const TEAMS_CHANNEL_ID = /^19:[A-Za-z0-9_.\-]{1,200}@thread\.(tacv2|skype)$/;

/** Bot Framework errors retrying cannot fix: the bot was removed, or the channel is gone. */
const PERMANENT_STATUS = new Set([400, 401, 403, 404]);

export type TeamsPostResult = { ok: boolean; status?: number; error?: string; permanent?: boolean };

/** Starts a new thread in a team channel with the alert's card. */
export async function postToTeamsChannel(
	bot: TeamsBot,
	target: { serviceUrl: string; tenantId: string; channelId: string },
	activity: Record<string, unknown>,
	deps: BotDeps = {}
): Promise<TeamsPostResult> {
	const m = getMessage();
	try {
		await connector(
			bot,
			target.serviceUrl,
			"v3/conversations",
			{
				method: "POST",
				json: {
					isGroup: true,
					tenantId: target.tenantId,
					channelData: { channel: { id: target.channelId }, tenant: { id: target.tenantId } },
					activity,
				},
			},
			deps
		);
		return { ok: true };
	} catch (err) {
		if (err instanceof SsrfError) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_ADDRESS_REFUSED };
		if (err instanceof SourceResponseError) {
			return { ok: false, status: err.status, permanent: PERMANENT_STATUS.has(err.status), error: m.ALERT_DELIVERY_HTTP_STATUS(err.status) };
		}
		return { ok: false, error: /timed out/i.test(String((err as Error)?.message)) ? m.ALERT_DELIVERY_TIMEOUT : m.ALERT_DELIVERY_UNREACHABLE };
	}
}
