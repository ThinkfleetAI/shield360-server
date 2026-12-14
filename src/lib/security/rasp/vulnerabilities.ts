import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { appNameOf, firstAppName } from "@/lib/security/app-identity";
import { CONFIG_VERSION, EVENT_ID, FRAMEWORK, INPUT_KEY, METHOD, RASP_LIMITS_EVENT, ROUTE, SINK } from "./events";
import { RASP_LANGUAGES } from "./types";
import {
	RASP_VULN_FINGERPRINT,
	RASP_VULN_NOTE_MAX,
	RASP_VULN_POSITIONS,
	RASP_VULN_RULES,
	isRaspVulnStatus,
	type RaspVulnStatus,
	type RaspVulnerability,
} from "./vulnerability-types";

// SHIELD: passive IAST — vulnerability reports (sdk/rasp/README.md "Passive
// IAST"): what ingest accepts, how findings are read back folded by
// fingerprint, and the status a team sets on each.
//
// A report names a rule, a sink, a route and an input's location, never a
// value; there is no snippet. Every attribute is an enum or a bounded,
// shaped string, and the fingerprint must be the hash of the route, sink,
// input key and rule the report carries, so a finding cannot be filed under
// another's fingerprint. Reads carry the tenant's predicate on the shared
// table; statuses are kept per database config (the current project's
// environment), never taken from the request.

export const RASP_VULN_ATTRS = {
	kind: "shield360.rasp.kind",
	eventId: "shield360.rasp.event_id",
	app: "shield360.rasp.app",
	rule: "shield360.rasp.rule",
	sink: "shield360.rasp.sink",
	source: "shield360.rasp.source",
	inputKey: "shield360.rasp.input_key",
	route: "shield360.rasp.route",
	method: "shield360.rasp.method",
	framework: "shield360.rasp.framework",
	language: "shield360.rasp.language",
	configVersion: "shield360.rasp.config_version",
	fingerprint: "shield360.rasp.vuln.fingerprint",
	position: "shield360.rasp.vuln.position",
	location: "shield360.rasp.vuln.location",
	count: "shield360.rasp.count",
} as const;

/** `path:line`, as the SDKs write it. */
const LOCATION = /^[A-Za-z0-9_./@+~-]{1,240}:\d{1,7}$/;

type Attrs = Record<string, unknown>;
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const oneOf = (values: readonly string[], value: unknown): string | null => (values.includes(text(value)) ? text(value) : null);
const optional = (value: unknown, shape: RegExp, max: number): string | null => {
	const v = text(value);
	if (!v) return "";
	return v.length <= max && shape.test(v) ? v : null;
};

/** The fingerprint the contract defines: SHA-256 of route, sink, input key and rule (NUL-separated), first 32 hex. */
export function raspVulnFingerprint(route: string, sink: string, inputKey: string, rule: string): string {
	return createHash("sha256").update([route, sink, inputKey, rule].join("\u0000")).digest("hex").slice(0, 32);
}

export type CheckedRaspVulnerability = { ok: true; attrs: Attrs } | { ok: false; reason: string };

/** A vulnerability report's attributes as they may be stored, or why not. */
export function checkRaspVulnerability(raw: Attrs, resource: Attrs): CheckedRaspVulnerability {
	const A = RASP_VULN_ATTRS;
	if (text(raw[A.kind]) !== "vulnerability") return { ok: false, reason: "kind" };
	const app = firstAppName(raw[A.app], resource["service.name"]);
	if (!app) return { ok: false, reason: "app" };
	const rule = oneOf(RASP_VULN_RULES, raw[A.rule]);
	if (!rule) return { ok: false, reason: "rule" };
	const sink = optional(raw[A.sink], SINK, RASP_LIMITS_EVENT.sink);
	if (!sink) return { ok: false, reason: "sink" };
	const inputKey = optional(raw[A.inputKey], INPUT_KEY, RASP_LIMITS_EVENT.inputKey);
	if (!inputKey) return { ok: false, reason: "input_key" };
	const route = optional(raw[A.route], ROUTE, RASP_LIMITS_EVENT.route);
	if (route === null) return { ok: false, reason: "route" };
	const source = text(raw[A.source]);
	if (source && source !== "request") return { ok: false, reason: "source" };
	const language = text(raw[A.language]) ? oneOf(RASP_LANGUAGES, raw[A.language]) : "";
	if (language === null) return { ok: false, reason: "language" };
	const position = text(raw[A.position]) ? oneOf(RASP_VULN_POSITIONS, raw[A.position]) : "";
	if (position === null) return { ok: false, reason: "position" };
	const location = optional(raw[A.location], LOCATION, 256);
	if (location === null) return { ok: false, reason: "location" };
	const method = optional(text(raw[A.method]).toUpperCase(), METHOD, 10);
	const framework = optional(raw[A.framework], FRAMEWORK, 32);
	const configVersion = optional(raw[A.configVersion], CONFIG_VERSION, 64);
	if (method === null || framework === null || configVersion === null) return { ok: false, reason: "attributes" };
	const eventId = text(raw[A.eventId]).toLowerCase();
	if (!EVENT_ID.test(eventId)) return { ok: false, reason: "event_id" };
	const fingerprint = text(raw[A.fingerprint]).toLowerCase();
	if (!RASP_VULN_FINGERPRINT.test(fingerprint) || fingerprint !== raspVulnFingerprint(route, sink, inputKey, rule)) return { ok: false, reason: "fingerprint" };
	const count = Number(raw[A.count] ?? 1);
	return {
		ok: true,
		attrs: {
			[A.eventId]: eventId,
			[A.app]: app,
			[A.rule]: rule,
			[A.sink]: sink,
			[A.inputKey]: inputKey,
			[A.route]: route,
			[A.method]: method,
			[A.framework]: framework,
			[A.language]: language,
			[A.configVersion]: configVersion,
			[A.fingerprint]: fingerprint,
			[A.position]: position,
			[A.location]: location,
			[A.count]: Number.isInteger(count) && count >= 1 ? Math.min(count, RASP_LIMITS_EVENT.maxCount) : 1,
		},
	};
}

// ---- Reading findings --------------------------------------------------------

/** Findings returned per read. */
export const RASP_VULN_LIMIT = 500;
/** How far back a read may look. */
export const RASP_VULN_MAX_DAYS = 400;
export const RASP_VULN_DEFAULT_DAYS = 30;

/** The window of a read from `start` / `end` (ISO), defaulting to the last 30 days; null when invalid. */
export function parseVulnWindow(params: URLSearchParams, now = new Date()): Window | null {
	const end = params.get("end") ? new Date(String(params.get("end"))) : now;
	const start = params.get("start") ? new Date(String(params.get("start"))) : new Date(end.getTime() - RASP_VULN_DEFAULT_DAYS * 86_400_000);
	if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) return null;
	if (end.getTime() - start.getTime() > RASP_VULN_MAX_DAYS * 86_400_000) return null;
	return { start, end } as Window;
}

/**
 * The query, built without running it so its shape is tested on its own. The
 * app, when given, is a bound parameter; "many" binds the names one app goes by
 * (SHIELD: app identity, lib/security/app-aliases.ts) as an array.
 */
export function raspVulnQuery(tenantId: string, window: Window, byApp: boolean | "many"): string {
	const t = tenantPredicate(tenantId);
	return `SELECT fingerprint, any(rule) AS rule, any(sink) AS sink, any(input_key) AS input_key, any(route) AS route,
		argMax(method, occurred_at) AS method, argMax(position, occurred_at) AS position,
		argMaxIf(location, occurred_at, location != '') AS location, argMax(language, occurred_at) AS language,
		groupUniqArray(20)(app) AS apps, groupUniqArrayIf(20)(environment, environment != '') AS environments,
		toString(min(occurred_at)) AS first_seen, toString(max(occurred_at)) AS last_seen, sum(count) AS count
		FROM ${COLLECTOR_TABLES.raspVulnerabilities} FINAL
		WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}${byApp === "many" ? " AND has({apps:Array(String)}, app)" : byApp ? " AND app = {app:String}" : ""}
		GROUP BY fingerprint ORDER BY max(occurred_at) DESC, fingerprint LIMIT ${RASP_VULN_LIMIT}`;
}

/** Whether a fingerprint has been reported in this tenant (before a status is set on it). */
export function raspVulnExistsQuery(tenantId: string): string {
	return `SELECT 1 AS found FROM ${COLLECTOR_TABLES.raspVulnerabilities} WHERE ${tenantPredicate(tenantId)} AND fingerprint = {fingerprint:String} LIMIT 1`;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const strings = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean).sort() : []);

async function read(query: string, tenantId: string, params: Record<string, string | string[]>): Promise<Row[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as Row[];
}

type StatusRow = { fingerprint: string; status: string; note: string | null; updatedAt: Date };

/** Folds a ClickHouse row and the stored status into one finding. */
export function toVulnerability(r: Row, status: StatusRow | undefined): RaspVulnerability {
	const lastSeen = str(r.last_seen);
	const decided: RaspVulnStatus = status && isRaspVulnStatus(status.status) ? status.status : "open";
	const updatedAt = status ? status.updatedAt.toISOString() : null;
	const lastMs = Date.parse(`${lastSeen.replace(" ", "T")}Z`);
	return {
		fingerprint: str(r.fingerprint),
		rule: str(r.rule),
		sink: str(r.sink),
		inputKey: str(r.input_key),
		route: str(r.route),
		method: str(r.method),
		position: str(r.position),
		location: str(r.location),
		language: str(r.language),
		apps: strings(r.apps),
		environments: strings(r.environments),
		firstSeen: str(r.first_seen),
		lastSeen,
		count: num(r.count),
		status: decided,
		note: status?.note || "",
		statusUpdatedAt: updatedAt,
		seenSinceFixed: decided === "fixed" && !!status && Number.isFinite(lastMs) && lastMs > status.updatedAt.getTime(),
	};
}

/** The tenant's findings in the window, newest first, with their statuses. `unavailable` when the table is not there yet. */
export async function listRaspVulnerabilities(tenantId: string, window: Window, app?: string | string[]): Promise<{ vulnerabilities: RaspVulnerability[]; unavailable: boolean }> {
	// SHIELD: app identity — several names: every one well formed, at most 64.
	const names = Array.isArray(app) ? Array.from(new Set(app.map(appNameOf).filter(Boolean))).slice(0, 64) : [];
	const name = Array.isArray(app) ? (names.length === 1 ? names[0] : "") : app ? appNameOf(app) : "";
	const many = names.length > 1;
	let rows: Row[];
	try {
		rows = await read(raspVulnQuery(tenantId, window, many ? "many" : !!name), tenantId, many ? { apps: names } : name ? { app: name } : {});
	} catch (err) {
		if (isMissingTable(err)) return { vulnerabilities: [], unavailable: true };
		throw err;
	}
	const fingerprints = rows.map((r) => str(r.fingerprint)).filter((f) => RASP_VULN_FINGERPRINT.test(f));
	const statuses = fingerprints.length
		? await prisma.raspVulnerabilityStatus.findMany({
				where: { databaseConfigId: tenantId, fingerprint: { in: fingerprints } },
				select: { fingerprint: true, status: true, note: true, updatedAt: true },
			})
		: [];
	const byFingerprint = new Map(statuses.map((s) => [s.fingerprint, s]));
	return { vulnerabilities: rows.map((r) => toVulnerability(r, byFingerprint.get(str(r.fingerprint)))), unavailable: false };
}

/** Whether the fingerprint was reported in this tenant. */
export async function raspVulnerabilityExists(tenantId: string, fingerprint: string): Promise<boolean> {
	try {
		const rows = await read(raspVulnExistsQuery(tenantId), tenantId, { fingerprint });
		return rows.length > 0;
	} catch (err) {
		if (isMissingTable(err)) return false;
		throw err;
	}
}

// ---- Statuses --------------------------------------------------------------------

export type RaspVulnStatusInput = { ok: true; fingerprint: string; status: RaspVulnStatus; note: string } | { ok: false; reason: "fingerprint" | "status" | "note" | "body" };

// Control characters, which a note never needs.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** A status change as a request asks for it, checked. */
export function parseVulnStatusInput(body: unknown): RaspVulnStatusInput {
	const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	if (!b) return { ok: false, reason: "body" };
	const fingerprint = typeof b.fingerprint === "string" ? b.fingerprint.trim().toLowerCase() : "";
	if (!RASP_VULN_FINGERPRINT.test(fingerprint)) return { ok: false, reason: "fingerprint" };
	if (!isRaspVulnStatus(b.status)) return { ok: false, reason: "status" };
	if (b.note !== undefined && b.note !== null && typeof b.note !== "string") return { ok: false, reason: "note" };
	const note = typeof b.note === "string" ? b.note.trim() : "";
	if (note.length > RASP_VULN_NOTE_MAX || CONTROL.test(note)) return { ok: false, reason: "note" };
	return { ok: true, fingerprint, status: b.status, note };
}

export type StoredVulnStatus = { status: RaspVulnStatus; note: string; updatedAt: string };

/** Sets a finding's status in this environment; returns it before and after, for the audit record. */
export async function saveRaspVulnStatus(
	databaseConfigId: string,
	input: { fingerprint: string; status: RaspVulnStatus; note: string },
	userId: string | null
): Promise<{ before: StoredVulnStatus | null; after: StoredVulnStatus }> {
	const where = { databaseConfigId_fingerprint: { databaseConfigId, fingerprint: input.fingerprint } };
	const existing = await prisma.raspVulnerabilityStatus.findUnique({ where });
	const data = { status: input.status, note: input.note || null, updatedByUserId: userId };
	const row = await prisma.raspVulnerabilityStatus.upsert({ where, create: { databaseConfigId, fingerprint: input.fingerprint, ...data }, update: data });
	const shape = (r: { status: string; note: string | null; updatedAt: Date }): StoredVulnStatus => ({
		status: isRaspVulnStatus(r.status) ? r.status : "open",
		note: r.note || "",
		updatedAt: r.updatedAt.toISOString(),
	});
	return { before: existing ? shape(existing) : null, after: shape(row) };
}
