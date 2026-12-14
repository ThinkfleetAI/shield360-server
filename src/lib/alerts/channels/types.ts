import net from "net";
import getMessage from "@/constants/messages";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { isCloudMetadataAddress, isPrivateAddress } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { isChannelType, type ChannelType, type ChannelView } from "@/lib/alerts/shared";
import { SLACK_CHANNEL_ID } from "@/lib/alerts/connections/slack";
import { TEAMS_CHANNEL_ID } from "@/lib/alerts/connections/teams/bot";

export { CHANNEL_TYPES, isChannelType, type ChannelType, type ChannelView } from "@/lib/alerts/shared";

// Alert channels: what each type needs, how its secret is kept, and what the
// API is allowed to show of it.
//
// A channel's secret — the Slack or Teams webhook URL, the generic webhook's
// URL and signing secret, the PagerDuty routing key — is stored encrypted
// with the application key and is never returned once saved. The API shows a
// masked hint ("hooks.slack.com/…/a1B2") so a person can tell channels apart.
// A change that leaves the secret out keeps the one already stored.

export type ChannelSecret = { url?: string; routingKey?: string; signingSecret?: string };
export type ChannelConfig = {
	recipients?: string[];
	/** Slack through the connected app instead of a webhook URL. */
	connectionId?: string;
	channelId?: string;
	channelName?: string;
};

export type ChannelInput = {
	name: string;
	type: ChannelType;
	enabled: boolean;
	config: ChannelConfig;
	/** Undefined on an update that leaves the secret as it is. */
	secret?: ChannelSecret;
	/** The channel now posts through a connected app, so a stored webhook URL is dropped. */
	clearSecret?: boolean;
};

export const PAGERDUTY_EVENTS_URL = "https://events.pagerduty.com/v2/enqueue";

/** Where Slack and Teams deliver incoming webhooks. Anything else is refused for those types. */
const SLACK_HOSTS = [/^hooks\.slack\.com$/, /^hooks\.slack-gov\.com$/];
const TEAMS_HOSTS = [
	/^[a-z0-9-]+\.webhook\.office\.com$/,
	/^outlook\.office(365)?\.com$/,
	/^[a-z0-9-]+(\.[a-z0-9-]+)*\.logic\.azure\.com$/,
	/^[a-z0-9-]+(\.[a-z0-9-]+)*\.api\.powerplatform\.com$/,
];

const EMAIL = /^[^\s@<>(),;:"\\]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}$/;
const ROUTING_KEY = /^[A-Za-z0-9]{20,64}$/;
const MIN_SIGNING_SECRET = 16;
const MAX_SIGNING_SECRET = 256;
const MAX_RECIPIENTS = 20;

type Result<T> = [string | null, T | null];

/**
 * An https URL a channel may post to. The full check — resolving the host and
 * refusing private and metadata addresses — happens again on every send
 * (safe-fetch); this refuses what is wrong on its face when the channel is saved.
 */
export function checkChannelUrl(raw: unknown, type: ChannelType): Result<string> {
	const m = getMessage();
	if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) return [m.ALERT_CHANNEL_URL_REQUIRED, null];
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return [m.ALERT_CHANNEL_URL_INVALID, null];
	}
	if (url.protocol !== "https:") return [m.ALERT_CHANNEL_URL_HTTPS, null];
	if (url.username || url.password) return [m.ALERT_CHANNEL_URL_INVALID, null];
	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
	if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host === "metadata.google.internal") {
		return [m.ALERT_CHANNEL_URL_PRIVATE, null];
	}
	if (net.isIP(host) && (isPrivateAddress(host) || isCloudMetadataAddress(host))) return [m.ALERT_CHANNEL_URL_PRIVATE, null];
	if (type === "slack" && !SLACK_HOSTS.some((re) => re.test(host))) return [m.ALERT_CHANNEL_URL_SLACK, null];
	if (type === "teams" && !TEAMS_HOSTS.some((re) => re.test(host))) return [m.ALERT_CHANNEL_URL_TEAMS, null];
	return [null, url.toString()];
}

function parseRecipients(raw: unknown): Result<string[]> {
	const m = getMessage();
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,;]+/) : [];
	const cleaned = Array.from(new Set(list.map((r) => (typeof r === "string" ? r.trim().toLowerCase() : "")).filter(Boolean)));
	if (!cleaned.length || cleaned.length > MAX_RECIPIENTS) return [m.ALERT_CHANNEL_RECIPIENTS_REQUIRED(MAX_RECIPIENTS), null];
	const bad = cleaned.find((r) => !EMAIL.test(r));
	if (bad) return [m.ALERT_CHANNEL_RECIPIENT_INVALID(bad.slice(0, 80)), null];
	return [null, cleaned];
}

/** The secret a type needs, from the body. Undefined when the body leaves it out. */
function parseSecret(type: ChannelType, raw: Record<string, unknown>, required: boolean): Result<ChannelSecret | undefined> {
	const m = getMessage();
	const given = (key: string) => raw[key] !== undefined && raw[key] !== null && raw[key] !== "";
	switch (type) {
		case "email":
			return [null, undefined];
		case "slack":
		case "teams": {
			if (!given("url")) return required ? [m.ALERT_CHANNEL_URL_REQUIRED, null] : [null, undefined];
			const [err, url] = checkChannelUrl(raw.url, type);
			return err ? [err, null] : [null, { url: url! }];
		}
		case "pagerduty": {
			if (!given("routingKey")) return required ? [m.ALERT_CHANNEL_ROUTING_KEY_INVALID, null] : [null, undefined];
			const key = typeof raw.routingKey === "string" ? raw.routingKey.trim() : "";
			if (!ROUTING_KEY.test(key)) return [m.ALERT_CHANNEL_ROUTING_KEY_INVALID, null];
			return [null, { routingKey: key }];
		}
		case "webhook": {
			// The URL and the signing secret are replaced together or not at all:
			// a new receiver needs to be told the secret it will verify with.
			if (!given("url") && !given("signingSecret")) return required ? [m.ALERT_CHANNEL_URL_REQUIRED, null] : [null, undefined];
			const [err, url] = checkChannelUrl(raw.url, type);
			if (err) return [err, null];
			const secret = typeof raw.signingSecret === "string" ? raw.signingSecret : "";
			if (secret.length < MIN_SIGNING_SECRET || secret.length > MAX_SIGNING_SECRET) {
				return [m.ALERT_CHANNEL_SIGNING_SECRET_INVALID(MIN_SIGNING_SECRET), null];
			}
			return [null, { url: url!, signingSecret: secret }];
		}
	}
}

const CONNECTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Types that can post through a connected app instead of a webhook URL. */
const APP_TYPES: ChannelType[] = ["slack", "teams"];

function parseAppTarget(type: ChannelType, raw: Record<string, unknown>): Result<ChannelConfig> {
	const m = getMessage();
	const connectionId = typeof raw.connectionId === "string" ? raw.connectionId.trim() : "";
	if (!CONNECTION_ID.test(connectionId)) return [m.ALERT_CONNECTION_NOT_FOUND, null];
	const channelId = typeof raw.channelId === "string" ? raw.channelId.trim() : "";
	if (!(type === "teams" ? TEAMS_CHANNEL_ID : SLACK_CHANNEL_ID).test(channelId)) return [m.ALERT_CONNECTION_CHANNEL_REQUIRED, null];
	const channelName = typeof raw.channelName === "string" ? raw.channelName.trim().replace(/^#/, "").slice(0, 80) : "";
	return [null, { connectionId, channelId, channelName: channelName || channelId }];
}

/** A channel from a request body; on update, anything left out keeps its value and the type is fixed. */
export function parseChannelInput(body: unknown, existing?: { name: string; type: string; enabled: boolean; config: unknown }): Result<ChannelInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;

	const type = existing ? existing.type : raw.type;
	if (!isChannelType(type)) return [m.ALERT_CHANNEL_INVALID_TYPE, null];
	if (existing && raw.type !== undefined && raw.type !== existing.type) return [m.ALERT_CHANNEL_TYPE_FIXED, null];

	const name = raw.name === undefined && existing ? existing.name : typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > 120) return [m.ALERT_CHANNEL_NAME_REQUIRED, null];

	const enabled = raw.enabled === undefined ? existing?.enabled ?? true : raw.enabled;
	if (typeof enabled !== "boolean") return [m.ALERT_RULE_INVALID_ENABLED, null];

	let config: ChannelConfig = (existing?.config as ChannelConfig) || {};
	if (type === "email" && (!existing || raw.recipients !== undefined)) {
		const [err, recipients] = parseRecipients(raw.recipients);
		if (err) return [err, null];
		config = { recipients: recipients! };
	}

	// Slack through the connected app: a workspace and a channel picked from its
	// list, and no secret of the channel's own. The service checks the
	// workspace is this organisation's.
	if (APP_TYPES.includes(type) && raw.connectionId !== undefined) {
		const [err, app] = parseAppTarget(type, raw);
		if (err) return [err, null];
		return [null, { name, type, enabled, config: app!, clearSecret: true }];
	}

	const [secretErr, secret] = parseSecret(type, raw, !existing);
	if (secretErr) return [secretErr, null];
	// A new webhook URL replaces the app; an update naming neither keeps what there is.
	if (type !== "email" && (secret || !existing)) config = {};

	return [null, { name, type, enabled, config, secret: secret ?? undefined }];
}

// ------------------------------------------------------------ the secret

export function encryptChannelSecret(secret: ChannelSecret): string {
	return encryptValue(JSON.stringify(secret));
}

/** The stored secret, decrypted. Empty when there is none or it cannot be read. */
export function decryptChannelSecret(stored: string | null | undefined): ChannelSecret {
	if (!stored) return {};
	try {
		const parsed = JSON.parse(decryptValue(stored, { logErrors: false }));
		return parsed && typeof parsed === "object" ? (parsed as ChannelSecret) : {};
	} catch {
		return {};
	}
}

/**
 * What may be shown of a secret: none of its characters. SHIELD: a routing
 * key shows as a mask alone, and a webhook as its host, which is not secret;
 * the last characters of a key or a URL's path narrow an attacker's guess.
 */
export function maskSecret(type: ChannelType, secret: ChannelSecret): string | null {
	if (type === "pagerduty") return secret.routingKey ? "••••" : null;
	if (!secret.url) return null;
	try {
		return `${new URL(secret.url).hostname}/…`;
	} catch {
		return "••••";
	}
}

/** Every value in a secret, for scrubbing from error messages. */
export function secretValues(secret: ChannelSecret): string[] {
	const values = [secret.url, secret.routingKey, secret.signingSecret].filter((v): v is string => !!v);
	// A URL's path and query are the secret part of it; scrub them on their own too.
	for (const value of [secret.url]) {
		if (!value) continue;
		try {
			const url = new URL(value);
			if (url.pathname.length > 4) values.push(url.pathname);
			if (url.search.length > 4) values.push(url.search);
		} catch {
			// Not a URL; the whole value is already listed.
		}
	}
	return values;
}

export function scrub(message: string, secret: ChannelSecret): string {
	let out = message;
	for (const value of secretValues(secret).sort((a, b) => b.length - a.length)) {
		if (value.length >= 4) out = out.split(value).join("[redacted]");
	}
	return out;
}

// -------------------------------------------------------------- the view

export type ChannelRow = {
	id: string;
	name: string;
	type: string;
	enabled: boolean;
	config: unknown;
	secret: string | null;
	secretHint: string | null;
	lastTestedAt: Date | null;
	lastTestOk: boolean | null;
	lastTestError: string | null;
	createdAt: Date;
	updatedAt: Date;
};


/** What the API returns for a channel. The encrypted secret is left behind. */
export function toChannelView(row: ChannelRow): ChannelView {
	const config = (row.config || {}) as ChannelConfig;
	return {
		id: row.id,
		name: row.name,
		type: (isChannelType(row.type) ? row.type : "webhook") as ChannelType,
		enabled: row.enabled,
		...(row.type === "email" ? { recipients: Array.isArray(config.recipients) ? config.recipients : [] } : {}),
		...(APP_TYPES.includes(row.type as ChannelType) && config.connectionId && config.channelId
			? { app: { connectionId: config.connectionId, channelId: config.channelId, channelName: config.channelName || config.channelId } }
			: {}),
		secretHint: row.secretHint,
		hasSecret: !!row.secret,
		lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
		lastTestOk: row.lastTestOk,
		lastTestError: row.lastTestError,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}
