import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import getMessage from "@/constants/messages";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { safeFetch, SourceResponseError, SsrfError, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { decryptValue, encryptValue } from "@/utils/crypto";

// "Add to Slack": an organisation installs the Shield360 Slack app in its
// workspace once, then picks channels from a list. Alerts are posted by the
// app's bot with chat.postMessage, instead of through a webhook URL someone
// had to create and paste.
//
// The app is Shield360's own on the hosted service; a self-hosted deployment
// registers its own from the manifest in docs/runbooks/alerts-slack.md and sets
// SLACK_CLIENT_ID and SLACK_CLIENT_SECRET. Without them the option is hidden
// and webhook URLs keep working.
//
// The install is OAuth v2 for a bot token. The state, the admin and the
// organisation ride in an encrypted, short-lived, http-only cookie, so the
// callback completes only the install the same admin started, for the same
// organisation. Only the bot token is kept, encrypted with the application key.

export const SLACK_API = "https://slack.com/api";
export const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
/**
 * Post, post to public channels without being invited, and list channels to pick from.
 * SHIELD: users:read and users:read.email identify who clicked Approve/Reject
 * on a gateway approval card (agent-gateway/approvals).
 */
export const SLACK_SCOPES = ["chat:write", "chat:write.public", "channels:read", "groups:read", "users:read", "users:read.email"];

export const SLACK_OAUTH_COOKIE = "s360_slack_install";
const COOKIE_PATH = "/api/alerting/slack";
const MAX_AGE_S = 600;
const TIMEOUT_MS = 10_000;
const MAX_CHANNEL_PAGES = 10;

export type SlackApp = { clientId: string; clientSecret: string; redirectUri: string };

export class SlackInstallError extends Error {}

/** The Slack app this deployment installs, or null when none is configured. */
export function slackApp(env: Record<string, string | undefined> = process.env): SlackApp | null {
	const clientId = env.SLACK_CLIENT_ID?.trim();
	const clientSecret = env.SLACK_CLIENT_SECRET?.trim();
	const base = appBaseUrl(env);
	if (!clientId || !clientSecret || !base) return null;
	// The configured public address, never the request's Host header: Slack
	// only redirects to the URLs registered on the app anyway.
	return { clientId, clientSecret, redirectUri: `${base}/api/alerting/slack/callback` };
}

type Pending = { organisationId: string; userId: string; state: string; exp: number };

const cookieFlags = (secure: boolean) => `Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;

/** Where to send the admin, and the cookie that must come back with them. */
export function startSlackInstall(app: SlackApp, organisationId: string, userId: string, now = Date.now()) {
	const state = randomBytes(24).toString("base64url");
	const pending: Pending = { organisationId, userId, state, exp: now + MAX_AGE_S * 1000 };
	const params = new URLSearchParams({
		client_id: app.clientId,
		scope: SLACK_SCOPES.join(","),
		redirect_uri: app.redirectUri,
		state,
	});
	return {
		location: `${SLACK_AUTHORIZE_URL}?${params}`,
		cookie: `${SLACK_OAUTH_COOKIE}=${encodeURIComponent(encryptValue(JSON.stringify(pending)))}; ${cookieFlags(
			app.redirectUri.startsWith("https:")
		)}; Max-Age=${MAX_AGE_S}`,
	};
}

export const clearSlackCookie = `${SLACK_OAUTH_COOKIE}=; Path=${COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0`;

function readPending(cookieHeader: string | null): Pending | null {
	const raw = (cookieHeader || "")
		.split(/;\s*/)
		.find((c) => c.startsWith(`${SLACK_OAUTH_COOKIE}=`))
		?.slice(SLACK_OAUTH_COOKIE.length + 1);
	if (!raw) return null;
	try {
		return JSON.parse(decryptValue(decodeURIComponent(raw), { logErrors: false })) as Pending;
	} catch {
		return null;
	}
}

export type SlackDeps = { fetchImpl?: typeof fetch; lookup?: LookupFn };

type SlackResponse = { ok?: boolean; error?: string };

async function slackCall<T extends SlackResponse>(
	method: string,
	init: { token?: string; form?: Record<string, string>; json?: unknown; query?: Record<string, string> },
	deps: SlackDeps,
	redact: string[] = []
): Promise<T> {
	const query = init.query ? `?${new URLSearchParams(init.query)}` : "";
	const headers: Record<string, string> = { "User-Agent": "Shield360-Alerts/1.0" };
	if (init.token) headers.Authorization = `Bearer ${init.token}`;
	let body: string | undefined;
	if (init.form) {
		headers["Content-Type"] = "application/x-www-form-urlencoded";
		body = new URLSearchParams(init.form).toString();
	} else if (init.json !== undefined) {
		headers["Content-Type"] = "application/json; charset=utf-8";
		body = JSON.stringify(init.json);
	}
	const result = await safeFetch<T>(`${SLACK_API}/${method}${query}`, {
		method: body === undefined ? "GET" : "POST",
		headers,
		body,
		timeoutMs: TIMEOUT_MS,
		redactValues: [init.token || "", ...redact].filter(Boolean),
		fetchImpl: deps.fetchImpl,
		lookup: deps.lookup,
	});
	return (result && typeof result === "object" ? result : {}) as T;
}

export type SlackInstall = { teamId: string; teamName: string; botUserId: string | null; botToken: string };

/**
 * Completes the install: checks it is the one this admin started for this
 * organisation, and trades the code for the bot token.
 */
export async function finishSlackInstall(
	request: Request,
	app: SlackApp,
	organisationId: string,
	userId: string,
	deps: SlackDeps = {},
	now = Date.now()
): Promise<SlackInstall> {
	const m = getMessage();
	const url = new URL(request.url);
	const pending = readPending(request.headers.get("cookie"));
	if (!pending || pending.exp < now) throw new SlackInstallError(m.ALERT_SLACK_INSTALL_EXPIRED);
	if (pending.userId !== userId || pending.organisationId !== organisationId) throw new SlackInstallError(m.ALERT_SLACK_INSTALL_OTHER_USER);
	const state = url.searchParams.get("state");
	if (!state || state !== pending.state) throw new SlackInstallError(m.ALERT_SLACK_INSTALL_UNVERIFIED);
	const refused = url.searchParams.get("error");
	if (refused) throw new SlackInstallError(m.ALERT_SLACK_INSTALL_DECLINED(refused.slice(0, 100)));
	const code = url.searchParams.get("code");
	if (!code) throw new SlackInstallError(m.ALERT_SLACK_INSTALL_UNVERIFIED);

	const result = await slackCall<SlackResponse & { access_token?: string; token_type?: string; bot_user_id?: string; team?: { id?: string; name?: string } }>(
		"oauth.v2.access",
		{ form: { client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: app.redirectUri } },
		deps,
		[app.clientSecret, code]
	).catch(() => {
		throw new SlackInstallError(m.ALERT_SLACK_INSTALL_FAILED("unreachable"));
	});
	if (!result.ok || !result.access_token || result.token_type !== "bot" || !result.team?.id) {
		throw new SlackInstallError(m.ALERT_SLACK_INSTALL_FAILED((result.error || "no_bot_token").slice(0, 100)));
	}
	return {
		teamId: result.team.id,
		teamName: (result.team.name || result.team.id).slice(0, 200),
		botUserId: result.bot_user_id || null,
		botToken: result.access_token,
	};
}

// ------------------------------------------------------------- the token

/** What a connection keeps encrypted: Slack's bot token, or where a Teams team is reached. */
export type ConnectionSecret = { botToken?: string; serviceUrl?: string; tenantId?: string };

export function encryptConnectionSecret(secret: ConnectionSecret): string {
	return encryptValue(JSON.stringify(secret));
}

export function decryptConnectionSecret(stored: string | null | undefined): ConnectionSecret {
	if (!stored) return {};
	try {
		const parsed = JSON.parse(decryptValue(stored, { logErrors: false }));
		return parsed && typeof parsed === "object" ? (parsed as ConnectionSecret) : {};
	} catch {
		return {};
	}
}

// ------------------------------------------------------------ the channels

export type SlackChannel = { id: string; name: string; isPrivate: boolean; isMember: boolean };

/** Channel ids as Slack issues them: public (C), private (G) or shared (C). */
export const SLACK_CHANNEL_ID = /^[CG][A-Z0-9]{6,20}$/;

/**
 * The channels the app can post to: every public channel (chat:write.public
 * posts without an invitation) and the private ones it has been invited to.
 */
export async function listSlackChannels(botToken: string, deps: SlackDeps = {}): Promise<SlackChannel[]> {
	const channels: SlackChannel[] = [];
	let cursor = "";
	for (let page = 0; page < MAX_CHANNEL_PAGES; page++) {
		const result = await slackCall<SlackResponse & {
			channels?: { id?: string; name?: string; is_private?: boolean; is_member?: boolean; is_archived?: boolean }[];
			response_metadata?: { next_cursor?: string };
		}>(
			"conversations.list",
			{ token: botToken, query: { types: "public_channel,private_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) } },
			deps
		);
		if (!result.ok) throw new SlackInstallError(getMessage().ALERT_SLACK_CHANNELS_FAILED((result.error || "error").slice(0, 100)));
		for (const c of result.channels || []) {
			if (!c.id || !c.name || c.is_archived) continue;
			channels.push({ id: c.id, name: c.name, isPrivate: !!c.is_private, isMember: !!c.is_member });
		}
		cursor = result.response_metadata?.next_cursor || "";
		if (!cursor) break;
	}
	return channels.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- sending

/** Slack errors retrying cannot fix: the token, the channel or the payload is wrong. */
const PERMANENT_ERRORS = new Set([
	"not_authed",
	"invalid_auth",
	"token_revoked",
	"token_expired",
	"account_inactive",
	"channel_not_found",
	"not_in_channel",
	"is_archived",
	"missing_scope",
	"restricted_action",
	"invalid_blocks",
	"msg_too_long",
	"no_text",
	"team_access_not_granted",
	"ekm_access_denied",
]);

export type SlackPostResult = { ok: boolean; status?: number; error?: string; permanent?: boolean };

/** Posts one message as the app. The token never appears in what is returned. */
export async function postSlackMessage(
	botToken: string,
	channelId: string,
	payload: Record<string, unknown>,
	deps: SlackDeps = {}
): Promise<SlackPostResult> {
	const m = getMessage();
	try {
		const result = await slackCall<SlackResponse>("chat.postMessage", { token: botToken, json: { ...payload, channel: channelId, unfurl_links: false } }, deps);
		if (result.ok) return { ok: true };
		const code = (result.error || "error").replace(/[^a-z_]/g, "").slice(0, 60) || "error";
		return { ok: false, permanent: PERMANENT_ERRORS.has(code), error: m.ALERT_DELIVERY_SLACK_ERROR(code) };
	} catch (err) {
		if (err instanceof SsrfError) return { ok: false, permanent: true, error: m.ALERT_DELIVERY_ADDRESS_REFUSED };
		if (err instanceof SourceResponseError) {
			const retryable = err.status === 408 || err.status === 429 || err.status >= 500;
			return { ok: false, status: err.status, permanent: !retryable, error: m.ALERT_DELIVERY_HTTP_STATUS(err.status) };
		}
		return { ok: false, error: /timed out/i.test(String((err as Error)?.message)) ? m.ALERT_DELIVERY_TIMEOUT : m.ALERT_DELIVERY_UNREACHABLE };
	}
}

// ------------------------------------------------- SHIELD: interactivity

/** Slack's request signing (v0): HMAC-SHA256 over "v0:<timestamp>:<body>". */
export function verifySlackSignature(
	signingSecret: string,
	headers: { timestamp: string | null; signature: string | null },
	body: string,
	nowMs = Date.now()
): boolean {
	const ts = Number(headers.timestamp);
	if (!signingSecret || !Number.isInteger(ts) || Math.abs(nowMs / 1000 - ts) > 300) return false;
	const sig = headers.signature || "";
	if (!/^v0=[0-9a-f]{64}$/.test(sig)) return false;
	const expected = `v0=${createHmac("sha256", signingSecret).update(`v0:${ts}:${body}`, "utf8").digest("hex")}`;
	const a = Buffer.from(sig);
	const b = Buffer.from(expected);
	return a.length === b.length && timingSafeEqual(a, b);
}

/** The signing secret for interactions, or null when buttons are not set up. */
export function slackSigningSecret(env: Record<string, string | undefined> = process.env): string | null {
	return env.SLACK_SIGNING_SECRET?.trim() || null;
}

/**
 * A workspace member's email, for matching them to a Shield360 account.
 * Null when the app lacks users:read.email (installed before it was asked
 * for) or the member has none.
 */
export async function slackUserEmail(botToken: string, userId: string, deps: SlackDeps = {}): Promise<string | null> {
	if (!/^[UW][A-Z0-9]{2,30}$/.test(userId)) return null;
	try {
		const result = await slackCall<SlackResponse & { user?: { profile?: { email?: string }; deleted?: boolean; is_bot?: boolean } }>(
			"users.info",
			{ token: botToken, query: { user: userId } },
			deps
		);
		if (!result.ok || result.user?.deleted || result.user?.is_bot) return null;
		const email = result.user?.profile?.email;
		return typeof email === "string" && email.includes("@") ? email.toLowerCase() : null;
	} catch {
		return null;
	}
}

const SLACK_RESPONSE_HOST = /^hooks\.slack\.com$/;

/** Replaces the message an interaction came from, through its response_url. Best effort. */
export async function respondToSlackInteraction(responseUrl: unknown, payload: Record<string, unknown>, deps: SlackDeps = {}): Promise<void> {
	if (typeof responseUrl !== "string" || responseUrl.length > 500) return;
	try {
		const url = new URL(responseUrl);
		if (url.protocol !== "https:" || !SLACK_RESPONSE_HOST.test(url.hostname)) return;
		await safeFetch(url.toString(), {
			method: "POST",
			headers: { "Content-Type": "application/json; charset=utf-8", "User-Agent": "Shield360-Alerts/1.0" },
			body: JSON.stringify(payload),
			timeoutMs: TIMEOUT_MS,
			redactValues: [responseUrl],
			fetchImpl: deps.fetchImpl,
			lookup: deps.lookup,
		});
	} catch {
		// The decision is recorded either way; the card simply keeps its buttons.
	}
}

/** Uninstalls the app's token from the workspace. Best effort: the connection is removed either way. */
export async function revokeSlackToken(botToken: string, deps: SlackDeps = {}): Promise<void> {
	await slackCall("auth.revoke", { token: botToken, form: {} }, deps).catch(() => undefined);
}
