import { createHash, createHmac } from "crypto";
import { gzipSync } from "zlib";
import type { SecurityEvent, SiemSeverity } from "@/lib/platform/siem/types";

// What each destination receives, built from normalised events. Pure
// functions: no network, no clock unless one is passed, so every format is
// tested byte for byte.

const PRODUCT_VERSION = "1.0";

// ---------------------------------------------------------------- splitting

/**
 * Splits payload units into chunks that each stay under `maxBytes` (and
 * `maxItems`), for destinations with a request size limit. A single unit
 * larger than the limit is sent alone rather than dropped: the destination
 * decides, and its refusal is reported like any other.
 */
export function chunkByBytes<T>(items: T[], size: (item: T) => number, maxBytes: number, maxItems = Infinity): T[][] {
	const chunks: T[][] = [];
	let current: T[] = [];
	let bytes = 0;
	for (const item of items) {
		const n = size(item);
		if (current.length && (bytes + n > maxBytes || current.length >= maxItems)) {
			chunks.push(current);
			current = [];
			bytes = 0;
		}
		current.push(item);
		bytes += n;
	}
	if (current.length) chunks.push(current);
	return chunks;
}

export const byteLength = (s: string) => Buffer.byteLength(s, "utf8");

// ---------------------------------------------------------------- Splunk HEC

export type SplunkSettings = { sourcetype?: string; index?: string; source?: string };

/** One HEC event object per Shield360 event, `event` being the OCSF record. */
export function splunkEvent(event: SecurityEvent, settings: SplunkSettings) {
	return {
		time: Date.parse(event.time) / 1000,
		host: event.host || "shield360",
		source: settings.source || "shield360",
		sourcetype: settings.sourcetype || "shield360:ocsf",
		...(settings.index ? { index: settings.index } : {}),
		event: event.ocsf,
		fields: {
			shield360_event_id: event.id,
			shield360_category: event.category,
			shield360_organisation_id: event.organisationId,
			...(event.projectId ? { shield360_project_id: event.projectId } : {}),
		},
	};
}

/** HEC accepts concatenated JSON objects; one per line keeps it readable. */
export function splunkBody(events: SecurityEvent[], settings: SplunkSettings): string {
	return events.map((e) => JSON.stringify(splunkEvent(e, settings))).join("\n");
}

// ------------------------------------------------------- Microsoft Sentinel

/**
 * A row for the custom table behind the data collection rule. Columns are
 * flat and typed for KQL; the whole OCSF record rides along as `Ocsf`
 * (dynamic) so nothing is lost to the flattening.
 */
export function sentinelRecord(event: SecurityEvent) {
	const o = event.ocsf;
	return {
		TimeGenerated: event.time,
		EventId: event.id,
		Category: event.category,
		Kind: event.kind,
		Severity: event.severity,
		Summary: event.summary,
		ClassUid: o.class_uid,
		ClassName: o.class_name,
		ActivityName: o.activity_name,
		TypeUid: o.type_uid,
		SeverityId: o.severity_id,
		UserName: event.user || "",
		DeviceHostname: event.host || "",
		OrganisationId: event.organisationId,
		ProjectId: event.projectId || "",
		Environment: event.environment || "",
		Ocsf: o,
	};
}

/** The Logs Ingestion API takes at most 1 MB per call. */
export const SENTINEL_MAX_BYTES = 1_000_000;

export function sentinelBodies(events: SecurityEvent[]): string[] {
	const rows = events.map((e) => JSON.stringify(sentinelRecord(e)));
	// Two bytes of array punctuation per row, plus the brackets.
	return chunkByBytes(rows, (r) => byteLength(r) + 1, SENTINEL_MAX_BYTES - 2).map((chunk) => `[${chunk.join(",")}]`);
}

// ---------------------------------------------------------------- Datadog

export type DatadogSettings = { service?: string; tags?: string };

const DATADOG_TAG = /^[A-Za-z][A-Za-z0-9_\-./:]{0,199}$/;

export function datadogTags(event: SecurityEvent, extra?: string): string {
	const tags = [
		`shield360_category:${event.category}`,
		`severity:${event.severity}`,
		...(event.environment ? [`env:${event.environment}`] : []),
		...(extra || "").split(",").map((t) => t.trim()).filter((t) => DATADOG_TAG.test(t)),
	];
	return tags.join(",");
}

export function datadogLog(event: SecurityEvent, settings: DatadogSettings) {
	return {
		ddsource: "shield360",
		service: settings.service || "shield360",
		hostname: event.host || "shield360",
		ddtags: datadogTags(event, settings.tags),
		message: event.summary,
		status: event.severity === "high" ? "error" : event.severity === "medium" ? "warn" : "info",
		timestamp: Date.parse(event.time),
		evt: { id: event.id, name: event.kind, category: event.category },
		ocsf: event.ocsf,
	};
}

/** Datadog: at most 1000 entries and 5 MB (uncompressed) per request. */
export const DATADOG_MAX_ITEMS = 1000;
export const DATADOG_MAX_BYTES = 5_000_000;

export function datadogBodies(events: SecurityEvent[], settings: DatadogSettings): string[] {
	const rows = events.map((e) => JSON.stringify(datadogLog(e, settings)));
	return chunkByBytes(rows, (r) => byteLength(r) + 1, DATADOG_MAX_BYTES - 2, DATADOG_MAX_ITEMS).map((c) => `[${c.join(",")}]`);
}

// ---------------------------------------------------------------- Elastic

/**
 * `_bulk` NDJSON. `create` with the stable id as `_id` makes delivery
 * idempotent: a resent event is a 409 the exporter counts as delivered, and
 * works for both plain indices and data streams.
 */
export function elasticBulkBody(events: SecurityEvent[], index: string): string {
	return (
		events
			.map(
				(e) =>
					`${JSON.stringify({ create: { _index: index, _id: e.id } })}\n${JSON.stringify({
						"@timestamp": e.time,
						event: { id: e.id, kind: "alert", category: e.category, action: e.kind, severity: e.ocsf.severity_id },
						message: e.summary,
						ocsf: e.ocsf,
					})}`
			)
			.join("\n") + "\n"
	);
}

export type ElasticBulkItem = { create?: { status?: number; error?: { type?: string; reason?: string } } };

/** Item statuses that mean "stored": created, or already there from an earlier try. */
export function elasticBulkFailures(response: unknown): { status: number; type: string }[] {
	const body = response as { errors?: boolean; items?: ElasticBulkItem[] };
	if (!body || typeof body !== "object" || !Array.isArray(body.items)) {
		return [{ status: 502, type: "unexpected_response" }];
	}
	if (!body.errors) return [];
	return body.items
		.map((item) => item.create || {})
		.filter((c) => c.status !== undefined && ![200, 201, 409].includes(c.status))
		.map((c) => ({ status: c.status || 0, type: String(c.error?.type || "error").slice(0, 64) }));
}

// ---------------------------------------------------------------- webhook

export const WEBHOOK_SIGNATURE_HEADER = "Shield360-Signature";

/** NDJSON: one OCSF event per line, each with its stable id in `metadata.uid`. */
export function webhookBody(events: SecurityEvent[]): string {
	return events.map((e) => JSON.stringify(e.ocsf)).join("\n") + "\n";
}

/**
 * `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. The timestamp is
 * signed with the body so a captured delivery cannot be replayed later.
 */
export function webhookSignature(secret: string, body: string, timestampSeconds: number): string {
	const mac = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`).digest("hex");
	return `t=${timestampSeconds},v1=${mac}`;
}

/** The receiving side of the signature, as the docs describe it. */
export function verifyWebhookSignature(
	secret: string,
	body: string,
	header: string,
	nowSeconds: number,
	toleranceSeconds = 300
): boolean {
	const parts = Object.fromEntries(
		header.split(",").map((p) => {
			const i = p.indexOf("=");
			return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
		})
	);
	const t = Number(parts.t);
	if (!Number.isFinite(t) || Math.abs(nowSeconds - t) > toleranceSeconds) return false;
	const expected = webhookSignature(secret, body, t).split("v1=")[1];
	const given = String(parts.v1 || "");
	if (given.length !== expected.length) return false;
	let diff = 0;
	for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
	return diff === 0;
}

// ---------------------------------------------------------------- Amazon S3

export type S3Object = { key: string; body: Buffer; events: number };

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Gzip NDJSON objects, partitioned by the day the events happened:
 * `<prefix>year=YYYY/month=MM/day=DD/shield360-<first>-<hash>.ndjson.gz`.
 * The name is derived from the events it holds, so a retried batch
 * overwrites its own object rather than writing a second copy.
 */
export function s3Objects(events: SecurityEvent[], prefix = ""): S3Object[] {
	const byDay = new Map<string, SecurityEvent[]>();
	for (const e of events) {
		const d = new Date(e.time);
		const day = `year=${d.getUTCFullYear()}/month=${pad(d.getUTCMonth() + 1)}/day=${pad(d.getUTCDate())}`;
		byDay.set(day, [...(byDay.get(day) || []), e]);
	}
	const base = prefix && !prefix.endsWith("/") ? `${prefix}/` : prefix;
	return Array.from(byDay.entries()).map(([day, list]) => {
		const hash = createHash("sha256").update(list.map((e) => e.id).join(",")).digest("hex").slice(0, 16);
		const first = list[0].time.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
		const ndjson = list.map((e) => JSON.stringify(e.ocsf)).join("\n") + "\n";
		return { key: `${base}${day}/shield360-${first}-${hash}.ndjson.gz`, body: gzipSync(Buffer.from(ndjson, "utf8")), events: list.length };
	});
}

// ------------------------------------------------------------ syslog and CEF

const CEF_SEVERITY: Record<SiemSeverity, number> = { informational: 1, low: 3, medium: 5, high: 8 };
const SYSLOG_SEVERITY: Record<SiemSeverity, number> = { informational: 6, low: 5, medium: 4, high: 3 };
/** Facility 13: log audit. */
const SYSLOG_FACILITY = 13;

/** CEF header fields escape backslash and pipe. */
export const cefHeader = (value: string) => value.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
/** CEF extension values escape backslash, equals and line breaks. */
export const cefValue = (value: string) =>
	value.replace(/\\/g, "\\\\").replace(/=/g, "\\=").replace(/\r\n|\r|\n/g, "\\n");

export function cefMessage(event: SecurityEvent): string {
	const o = event.ocsf as Record<string, unknown>;
	const ext: [string, string | number | undefined][] = [
		["rt", Date.parse(event.time)],
		["externalId", event.id],
		["cat", event.category],
		["act", (o.action as string) || (o.activity_name as string)],
		["outcome", (o.status as string) || undefined],
		["suser", event.user],
		["shost", event.host],
		["msg", event.summary],
		["cs1Label", "organisationId"],
		["cs1", event.organisationId],
		["cs2Label", "projectId"],
		["cs2", event.projectId],
		["cs3Label", "environment"],
		["cs3", event.environment],
		["cn1Label", "ocsfClassUid"],
		["cn1", o.class_uid as number],
	];
	const extension = ext
		.filter(([, v]) => v !== undefined && v !== "")
		.map(([k, v]) => `${k}=${cefValue(String(v))}`)
		.join(" ");
	return [
		"CEF:0",
		"Shield360",
		"Shield360",
		PRODUCT_VERSION,
		cefHeader(event.kind),
		cefHeader(event.summary.slice(0, 512)),
		String(CEF_SEVERITY[event.severity]),
		extension,
	].join("|");
}

const printable = (value: string, max: number) => (value.replace(/[^\x21-\x7e]/g, "").slice(0, max) || "-");

/**
 * RFC 5424, octet-counted for TLS transport (RFC 5425):
 * `<len> <PRI>1 TIMESTAMP HOSTNAME APP-NAME PROCID MSGID - MSG`.
 */
export function syslogFrame(event: SecurityEvent, format: "cef" | "json", hostname = "shield360"): string {
	const pri = SYSLOG_FACILITY * 8 + SYSLOG_SEVERITY[event.severity];
	const msg = format === "cef" ? cefMessage(event) : JSON.stringify(event.ocsf);
	const line = `<${pri}>1 ${event.time} ${printable(hostname, 255)} shield360 - ${printable(event.category, 32)} - ${msg}`;
	return `${byteLength(line)} ${line}`;
}
