import { randomBytes } from "crypto";
import getMessage from "@/constants/messages";
import { decryptValue, encryptValue } from "@/utils/crypto";
import {
	DATADOG_SITES,
	DEFAULT_ELASTIC_INDEX,
	DEFAULT_SENTINEL_STREAM,
	DEFAULT_SPLUNK_SOURCETYPE,
	DEFAULT_SYSLOG_PORT,
	DEFAULT_WAZUH_PORT,
	endpointFieldKeys,
	MIN_WEBHOOK_SECRET_LENGTH,
	secretFieldKeys,
	siemFields,
	SYSLOG_FORMATS,
} from "@/lib/platform/siem/fields";
import { isValidHost } from "@/lib/platform/siem/network";
import {
	isSiemCategory,
	isSiemDestinationType,
	LAGGING_AFTER_SECONDS,
	MASKED_SECRET,
	type SiemCategory,
	type SiemDestinationType,
	type SiemDestinationView,
	type SiemHealth,
	type SiemScope,
} from "@/lib/platform/siem/types";

// A destination's configuration: validating what the settings screen sends,
// keeping secrets apart from settings, encrypting them, and showing them
// again only as "stored".

export type Settings = Record<string, string>;
export type Secrets = Record<string, string>;

export type DestinationInput = {
	name: string;
	type: SiemDestinationType;
	scope: SiemScope;
	categories: SiemCategory[];
	settings: Settings;
	secrets: Secrets;
	backfillFrom?: Date;
};

export type DestinationPatch = {
	name?: string;
	categories?: SiemCategory[];
	settings?: Settings;
	secrets?: Secrets;
	paused?: boolean;
};

const MAX_NAME = 120;
/** How far back a backfill may start. Beyond it most sources have expired. */
export const MAX_BACKFILL_DAYS = 400;

const str = (v: unknown, max = 2048) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DCR_ID = /^dcr-[0-9a-f]{32}$/i;
const SENTINEL_STREAM = /^Custom-[A-Za-z0-9_]{1,100}$/;
const SPLUNK_NAME = /^[A-Za-z0-9_:.\-]{1,100}$/;
const ELASTIC_INDEX = /^[a-z0-9][a-z0-9._\-]{0,199}$/;
const DATADOG_SERVICE = /^[A-Za-z0-9_.\-/]{1,100}$/;
const S3_BUCKET = /^(?!xn--)(?!.*\.\.)[a-z0-9][a-z0-9.\-]{1,61}[a-z0-9]$/;
const AWS_REGION = /^[a-z]{2}(-gov|-iso[a-z]*)?-[a-z]+-\d$/;
const S3_PREFIX = /^[A-Za-z0-9!_.*'()\-/=]{0,200}$/;
const ROLE_ARN = /^arn:aws(-[a-z]+)*:iam::\d{12}:role\/[A-Za-z0-9+=,.@_\-/]{1,512}$/;
const EXTERNAL_ID = /^[A-Za-z0-9+=,.@:\/\-]{2,1224}$/;
const SENTINEL_HOST = /\.(ingest\.monitor\.azure\.com|ingest\.monitor\.azure\.us|ingest\.monitor\.azure\.cn)$/i;
// SHIELD: Wazuh — API user names: letters, digits and . _ - (Wazuh allows 4-64).
const WAZUH_USER = /^[A-Za-z0-9._-]{4,64}$/;

/** An https URL with no credentials, query or fragment. */
function httpsUrl(raw: string, allowHttp = false): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) return null;
	if (url.username || url.password || url.search || url.hash) return null;
	return url.toString().replace(/\/+$/, "");
}

/** A fresh external ID for an S3 role's trust policy, chosen by Shield360. */
export function newExternalId(organisationId: string): string {
	return `shield360-${organisationId.slice(0, 24)}-${randomBytes(12).toString("hex")}`;
}

/**
 * Checks and normalises one type's settings and secrets. `required` secrets
 * are only demanded when there are none stored to fall back on.
 */
export function validateTypeConfig(
	type: SiemDestinationType,
	settingsIn: Record<string, unknown>,
	secretsIn: Record<string, unknown>,
	options: { secretsStored?: Secrets; allowHttp?: boolean } = {}
): [string | null, { settings: Settings; secrets: Secrets } | null] {
	const m = getMessage();
	const fields = siemFields(type);
	const settings: Settings = {};
	const secrets: Secrets = {};
	for (const field of fields) {
		if (field.kind === "secret") {
			const value = str(secretsIn[field.key], 8192);
			if (value) secrets[field.key] = value;
			else if (field.required && !options.secretsStored?.[field.key]) return [m.SIEM_ERROR_FIELD_REQUIRED(field.label), null];
			continue;
		}
		const value = str(settingsIn[field.key], field.kind === "textarea" ? 16384 : 2048) || field.defaultValue || "";
		if (!value && field.required) return [m.SIEM_ERROR_FIELD_REQUIRED(field.label), null];
		if (value) settings[field.key] = value;
	}

	const bad = (label: string): [string, null] => [m.SIEM_ERROR_FIELD_INVALID(label), null];
	const label = (key: string) => fields.find((f) => f.key === key)?.label || key;

	switch (type) {
		case "splunk_hec": {
			const url = httpsUrl(settings.url, options.allowHttp);
			if (!url) return bad(label("url"));
			settings.url = url.replace(/\/services\/collector(\/event)?$/, "");
			settings.sourcetype = settings.sourcetype || DEFAULT_SPLUNK_SOURCETYPE;
			if (!SPLUNK_NAME.test(settings.sourcetype)) return bad(label("sourcetype"));
			if (settings.index && !SPLUNK_NAME.test(settings.index)) return bad(label("index"));
			break;
		}
		case "sentinel": {
			const url = httpsUrl(settings.dceEndpoint);
			if (!url || !SENTINEL_HOST.test(new URL(url).hostname)) return bad(label("dceEndpoint"));
			settings.dceEndpoint = url;
			if (!DCR_ID.test(settings.dcrImmutableId)) return bad(label("dcrImmutableId"));
			settings.streamName = settings.streamName || DEFAULT_SENTINEL_STREAM;
			if (!SENTINEL_STREAM.test(settings.streamName)) return bad(label("streamName"));
			if (!GUID.test(settings.tenantId)) return bad(label("tenantId"));
			if (!GUID.test(settings.clientId)) return bad(label("clientId"));
			break;
		}
		case "datadog": {
			if (!DATADOG_SITES[settings.site]) return bad(label("site"));
			if (settings.service && !DATADOG_SERVICE.test(settings.service)) return bad(label("service"));
			if (settings.tags && settings.tags.length > 1000) return bad(label("tags"));
			break;
		}
		case "elastic": {
			const url = httpsUrl(settings.url, options.allowHttp);
			if (!url) return bad(label("url"));
			settings.url = url;
			settings.index = settings.index || DEFAULT_ELASTIC_INDEX;
			if (!ELASTIC_INDEX.test(settings.index)) return bad(label("index"));
			break;
		}
		case "webhook": {
			const url = httpsUrl(settings.url, options.allowHttp);
			if (!url) return bad(label("url"));
			settings.url = url;
			if (secrets.signingSecret && secrets.signingSecret.length < MIN_WEBHOOK_SECRET_LENGTH) {
				return [m.SIEM_ERROR_WEBHOOK_SECRET_SHORT(MIN_WEBHOOK_SECRET_LENGTH), null];
			}
			break;
		}
		case "s3": {
			if (!S3_BUCKET.test(settings.bucket)) return bad(label("bucket"));
			if (!AWS_REGION.test(settings.region)) return bad(label("region"));
			if (settings.prefix && !S3_PREFIX.test(settings.prefix)) return bad(label("prefix"));
			if (!ROLE_ARN.test(settings.roleArn)) return bad(label("roleArn"));
			// The external ID is Shield360's to choose, never the caller's: a
			// caller-chosen one would let a tenant name another's role.
			if (settingsIn.externalId !== undefined && typeof settingsIn.externalId === "string" && EXTERNAL_ID.test(settingsIn.externalId)) {
				settings.externalId = settingsIn.externalId;
			}
			break;
		}
		case "syslog": {
			if (!isValidHost(settings.host)) return bad(label("host"));
			const port = Number(settings.port || DEFAULT_SYSLOG_PORT);
			if (!Number.isInteger(port) || port < 1 || port > 65535) return bad(label("port"));
			settings.port = String(port);
			if (!(SYSLOG_FORMATS as readonly string[]).includes(settings.format)) return bad(label("format"));
			if (settings.caCertificate && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(settings.caCertificate)) {
				return bad(label("caCertificate"));
			}
			break;
		}
		// SHIELD: Wazuh — a host and port, an API user name, an optional CA and certificate name.
		case "wazuh": {
			if (!isValidHost(settings.host)) return bad(label("host"));
			const port = Number(settings.port || DEFAULT_WAZUH_PORT);
			if (!Number.isInteger(port) || port < 1 || port > 65535) return bad(label("port"));
			settings.port = String(port);
			if (!WAZUH_USER.test(settings.username)) return bad(label("username"));
			if (settings.caCertificate && !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(settings.caCertificate)) {
				return bad(label("caCertificate"));
			}
			if (settings.certificateName && !isValidHost(settings.certificateName)) return bad(label("certificateName"));
			break;
		}
	}
	return [null, { settings, secrets }];
}

function parseCategories(raw: unknown): SiemCategory[] | null {
	if (!Array.isArray(raw)) return null;
	const list = Array.from(new Set(raw.filter(isSiemCategory)));
	return list.length && list.length === new Set(raw).size ? list : null;
}

function parseDate(raw: unknown): Date | null | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	if (typeof raw !== "string") return null;
	const d = new Date(raw);
	return Number.isNaN(d.getTime()) ? null : d;
}

/** A backfill start: a date in the past, and not before retention runs out. */
export function checkBackfillFrom(from: Date, now = new Date()): string | null {
	const m = getMessage();
	if (from.getTime() > now.getTime()) return m.SIEM_ERROR_BACKFILL_FUTURE;
	if (now.getTime() - from.getTime() > MAX_BACKFILL_DAYS * 86400000) return m.SIEM_ERROR_BACKFILL_TOO_OLD(MAX_BACKFILL_DAYS);
	return null;
}

export function parseBackfillInput(body: unknown, now = new Date()): [string | null, Date | null] {
	const m = getMessage();
	const from = parseDate((body as { from?: unknown })?.from);
	if (!from) return [m.SIEM_ERROR_BACKFILL_DATE, null];
	const err = checkBackfillFrom(from, now);
	return err ? [err, null] : [null, from];
}

export function parseCreateInput(body: unknown, options: { allowHttp?: boolean } = {}): [string | null, DestinationInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.SIEM_ERROR_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const name = str(raw.name, MAX_NAME);
	if (!name) return [m.SIEM_ERROR_NAME_REQUIRED, null];
	if (!isSiemDestinationType(raw.type)) return [m.SIEM_ERROR_TYPE_INVALID, null];
	const scope = raw.scope === undefined ? "organisation" : raw.scope;
	if (scope !== "organisation" && scope !== "project") return [m.SIEM_ERROR_SCOPE_INVALID, null];
	const categories = parseCategories(raw.categories);
	if (!categories) return [m.SIEM_ERROR_CATEGORIES_INVALID, null];
	const settingsIn = (raw.settings && typeof raw.settings === "object" ? raw.settings : {}) as Record<string, unknown>;
	const secretsIn = (raw.secrets && typeof raw.secrets === "object" ? raw.secrets : {}) as Record<string, unknown>;
	// A new destination's external ID is always minted by the server.
	const { externalId: _ignored, ...cleanSettings } = settingsIn;
	void _ignored;
	const [err, config] = validateTypeConfig(raw.type, cleanSettings, secretsIn, options);
	if (err || !config) return [err, null];
	const backfill = parseDate(raw.backfillFrom);
	if (backfill === null) return [m.SIEM_ERROR_BACKFILL_DATE, null];
	if (backfill) {
		const backfillErr = checkBackfillFrom(backfill);
		if (backfillErr) return [backfillErr, null];
	}
	return [null, { name, type: raw.type, scope, categories, settings: config.settings, secrets: config.secrets, backfillFrom: backfill }];
}

/**
 * Validates a change to an existing destination. Settings are replaced as a
 * whole; secrets left empty keep their stored value, except when a field
 * naming where data goes changed: then every secret must be entered again.
 */
export function parsePatchInput(
	body: unknown,
	existing: { type: SiemDestinationType; settings: Settings; secrets: Secrets },
	options: { allowHttp?: boolean } = {}
): [string | null, DestinationPatch | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.SIEM_ERROR_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const patch: DestinationPatch = {};
	if (raw.name !== undefined) {
		const name = str(raw.name, MAX_NAME);
		if (!name) return [m.SIEM_ERROR_NAME_REQUIRED, null];
		patch.name = name;
	}
	if (raw.type !== undefined && raw.type !== existing.type) return [m.SIEM_ERROR_TYPE_IMMUTABLE, null];
	if (raw.categories !== undefined) {
		const categories = parseCategories(raw.categories);
		if (!categories) return [m.SIEM_ERROR_CATEGORIES_INVALID, null];
		patch.categories = categories;
	}
	if (raw.paused !== undefined) {
		if (typeof raw.paused !== "boolean") return [m.SIEM_ERROR_PAUSED_INVALID, null];
		patch.paused = raw.paused;
	}
	if (raw.settings !== undefined || raw.secrets !== undefined) {
		const settingsIn = {
			...(raw.settings && typeof raw.settings === "object" ? (raw.settings as Record<string, unknown>) : existing.settings),
			// The S3 external ID is kept from the stored settings, never taken from the request.
			externalId: existing.settings.externalId,
		};
		const secretsIn = (raw.secrets && typeof raw.secrets === "object" ? raw.secrets : {}) as Record<string, unknown>;
		const endpointChanged = endpointFieldKeys(existing.type).some(
			(key) => raw.settings !== undefined && str((settingsIn as Record<string, unknown>)[key]) !== (existing.settings[key] || "")
		);
		const [err, config] = validateTypeConfig(existing.type, settingsIn, secretsIn, {
			secretsStored: endpointChanged ? {} : existing.secrets,
			allowHttp: options.allowHttp,
		});
		if (err || !config) {
			if (endpointChanged && secretFieldKeys(existing.type).some((k) => !str(secretsIn[k]))) {
				return [m.SIEM_ERROR_SECRETS_REQUIRED_ON_ENDPOINT_CHANGE, null];
			}
			return [err, null];
		}
		patch.settings = config.settings;
		patch.secrets = { ...(endpointChanged ? {} : existing.secrets), ...config.secrets };
	}
	return [null, patch];
}

// ------------------------------------------------------------------ secrets

export function encryptSecrets(secrets: Secrets): string | null {
	return Object.keys(secrets).length ? encryptValue(JSON.stringify(secrets)) : null;
}

export function decryptSecrets(stored: string | null | undefined): Secrets {
	if (!stored) return {};
	try {
		const parsed = JSON.parse(decryptValue(stored, { logErrors: false }));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Secrets) : {};
	} catch {
		return {};
	}
}

/** Which secrets are stored, each shown only as a mask. */
export function maskSecrets(type: SiemDestinationType, stored: string | null | undefined): Record<string, string> {
	const present = decryptSecrets(stored);
	const out: Record<string, string> = {};
	for (const key of secretFieldKeys(type)) if (present[key]) out[key] = MASKED_SECRET;
	return out;
}

/**
 * An error as it may be stored and shown: every secret of the destination
 * removed, and anything shaped like a credential, header or signed URL
 * removed too, in case a vendor echoed one back.
 */
export function redactError(message: unknown, secrets: string[] = [], max = 300): string {
	let out = String(message instanceof Error ? message.message : message ?? "");
	for (const s of secrets) {
		if (s && s.length >= 4) out = out.split(s).join("[redacted]");
	}
	// Scheme-prefixed credentials first: "Authorization: Bearer x" must lose x,
	// not just the word "Bearer".
	out = out
		.replace(/\b(Bearer|Splunk|ApiKey|Basic)\s+[A-Za-z0-9._~+/=\-]+/g, "$1 [redacted]")
		.replace(/(authorization|api[-_]?key|dd-api-key|x-api-key|token|secret|password|signature|client_secret)(["']?\s*[:=]\s*["']?)(?!\[redacted\]|Bearer |Splunk |ApiKey |Basic )[^\s"',;}]+/gi, "$1$2[redacted]")
		.replace(/(https?:\/\/[^\s?#"']+)\?[^\s"']*/g, "$1?[redacted]")
		.replace(/[\r\n\t]+/g, " ");
	return out.slice(0, max);
}

// --------------------------------------------------------------------- view

type Row = {
	id: string;
	name: string;
	type: string;
	projectId: string | null;
	settings: unknown;
	credentials: string | null;
	categories: string[];
	paused: boolean;
	startFrom: Date;
	createdAt: Date;
	updatedAt: Date;
	lastAttemptAt: Date | null;
	lastSuccessAt: Date | null;
	lastError: string | null;
	lastErrorAt: Date | null;
	lagSeconds: number | null;
	sentByHour: unknown;
	consecutiveFailures: number;
	nextAttemptAt: Date | null;
};

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export function eventsSentSince(sentByHour: unknown, now = new Date(), hours = 24): number {
	if (!sentByHour || typeof sentByHour !== "object") return 0;
	const cutoff = now.getTime() - hours * 3600000;
	let total = 0;
	for (const [hour, count] of Object.entries(sentByHour as Record<string, unknown>)) {
		const t = Date.parse(`${hour}:00:00Z`);
		// The current hour started less than `hours` ago as long as its end is past the cutoff.
		if (Number.isFinite(t) && t + 3600000 > cutoff) total += Number(count) || 0;
	}
	return total;
}

export function healthOf(row: Row, now = new Date()): SiemHealth {
	let status: SiemHealth["status"];
	if (row.paused) status = "paused";
	else if (row.consecutiveFailures > 0) status = "failing";
	else if (!row.lastSuccessAt) status = "pending";
	else if ((row.lagSeconds || 0) > LAGGING_AFTER_SECONDS) status = "lagging";
	else status = "healthy";
	return {
		status,
		lastSuccessAt: iso(row.lastSuccessAt),
		lastAttemptAt: iso(row.lastAttemptAt),
		lastError: row.lastError,
		lastErrorAt: iso(row.lastErrorAt),
		lagSeconds: row.lagSeconds,
		eventsSent24h: eventsSentSince(row.sentByHour, now),
		consecutiveFailures: row.consecutiveFailures,
		nextAttemptAt: iso(row.nextAttemptAt),
	};
}

/** The destination as the API returns it. Secrets appear only as masks. */
export function toView(row: Row, now = new Date()): SiemDestinationView {
	const type = (isSiemDestinationType(row.type) ? row.type : "webhook") as SiemDestinationType;
	const settings = row.settings && typeof row.settings === "object" && !Array.isArray(row.settings) ? (row.settings as Record<string, unknown>) : {};
	return {
		id: row.id,
		name: row.name,
		type,
		scope: row.projectId ? "project" : "organisation",
		projectId: row.projectId,
		settings,
		credentials: maskSecrets(type, row.credentials),
		categories: row.categories.filter(isSiemCategory),
		paused: row.paused,
		startFrom: row.startFrom.toISOString(),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		health: healthOf(row, now),
	};
}
