import { checkedTraceAttrs } from "@/lib/platform/collector/trace-ids";
import { firstAppName } from "@/lib/security/app-identity";
// SHIELD: behavior profiles — what a novel_behavior event's shape may be.
import { behaviorCategoryOfRule, isBehaviorShape } from "./behavior";
import { RASP_ATTACK_TYPES, RASP_DECISIONS, RASP_ECOSYSTEMS, RASP_EVENT_MODES, RASP_LANGUAGES, RASP_SOURCES, NEVER_BLOCKS, RULE_PREFIX, type RaspAttackType } from "./types";

// SHIELD: runtime protection (RASP) — what an SDK's RASP report may hold
// (sdk/rasp/README.md "Events"), checked before anything reaches ingest.
//
// Every attribute is an enum or a bounded, shaped string: an attack type,
// a rule of that attack type, a decision, a sink name, a route template, an
// input's location. A value never: `input_key` is a location such as
// `query.id`, and the optional snippet is kept only where the app and the
// organisation allow it (the route), masked again at ingest
// (retention/events.ts). An event that fails a check is dropped and counted,
// not stored in part.

export const RASP_EVENT_ATTRS = {
	eventId: "shield360.rasp.event_id",
	app: "shield360.rasp.app",
	attack: "shield360.rasp.attack",
	rule: "shield360.rasp.rule",
	decision: "shield360.rasp.decision",
	mode: "shield360.rasp.mode",
	sink: "shield360.rasp.sink",
	source: "shield360.rasp.source",
	inputKey: "shield360.rasp.input_key",
	route: "shield360.rasp.route",
	method: "shield360.rasp.method",
	framework: "shield360.rasp.framework",
	cve: "shield360.rasp.cve",
	configVersion: "shield360.rasp.config_version",
	language: "shield360.rasp.language",
	snippet: "shield360.rasp.snippet",
	/** SHIELD: RASP allow-list targets — the masked destination of an allow-list rule (sdk/rasp/README.md "Allow-list targets"). */
	target: "shield360.rasp.target",
	sqlDialect: "shield360.rasp.sql.dialect",
	count: "shield360.rasp.count",
	/** SHIELD: security event trace ids — the request's W3C trace and span (collector/trace-ids.ts). */
	traceId: "shield360.rasp.trace_id",
	spanId: "shield360.rasp.span_id",
	/** SHIELD: uploads — sdk/rasp/README.md "Upload event attributes"; only on the two upload attack types. */
	uploadType: "shield360.rasp.upload.type",
	uploadKind: "shield360.rasp.upload.kind",
	uploadExt: "shield360.rasp.upload.ext",
	uploadSize: "shield360.rasp.upload.size",
	uploadSha256: "shield360.rasp.upload.sha256",
	uploadSignature: "shield360.rasp.upload.signature",
	uploadEngine: "shield360.rasp.upload.engine",
	uploadDest: "shield360.rasp.upload.dest",
	uploadAction: "shield360.rasp.upload.action",
	/** SHIELD: AI attack agents — sdk/rasp/README.md "AI attack agents"; only on `ai_attack_agent`. */
	clientKind: "shield360.rasp.client_kind",
	agentReason: "shield360.rasp.reason",
	/** SHIELD: behavior profiles — sdk/rasp/README.md "Behavior profiles"; only on `novel_behavior`. */
	behaviorShape: "shield360.rasp.shape",
	profileVersion: "shield360.rasp.profile_version",
	/**
	 * SHIELD: attack evidence — sdk/rasp/README.md "Attack evidence". The
	 * attacker's input and the operation it reached (masked, bounded), sent
	 * only with `snippets: true` and kept only where the app sends snippets
	 * and the environment stores content (retention/events.ts); the code
	 * location (`path:line`, never content) on any event.
	 */
	payload: "shield360.rasp.payload",
	operation: "shield360.rasp.operation",
	location: "shield360.rasp.location",
} as const;

/** SHIELD: attack evidence — the attributes that are content: kept only where the app sends snippets and content is stored. */
export const RASP_CONTENT_ATTRS = [RASP_EVENT_ATTRS.snippet, RASP_EVENT_ATTRS.payload, RASP_EVENT_ATTRS.operation] as const;

/** SHIELD: attack evidence — a code location as the SDKs write it (`path:line`, as vulnerability reports). */
const CODE_LOCATION = /^[A-Za-z0-9_./@+~-]{1,240}:\d{1,7}$/;

const PROFILE_VERSION = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * SHIELD: behavior profiles — a novel_behavior event's shape (the SDK's
 * masked shape, checked for its category: the rule's) and the profile
 * version it was judged against. A missing or malformed shape refuses the
 * event (nothing else may be kept in its place); a malformed profile version
 * is dropped, the event kept. Nothing on other attack types.
 */
export function raspBehaviorAttrs(attack: string, rule: string, raw: Attrs): { ok: true; attrs: Attrs } | { ok: false } {
	if (attack !== "novel_behavior") return { ok: true, attrs: {} };
	const A = RASP_EVENT_ATTRS;
	const category = behaviorCategoryOfRule(rule);
	const shape = typeof raw[A.behaviorShape] === "string" ? (raw[A.behaviorShape] as string).trim() : "";
	if (!category || !isBehaviorShape(category, shape)) return { ok: false };
	const version = text(raw[A.profileVersion]);
	return { ok: true, attrs: { [A.behaviorShape]: shape, ...(PROFILE_VERSION.test(version) ? { [A.profileVersion]: version } : {}) } };
}

/** SHIELD: AI attack agents — the client kinds and mark reasons an event may carry. */
export const RASP_CLIENT_KINDS = ["ai_attack_agent", "scanner"] as const;
export const RASP_AGENT_REASONS = ["fingerprint", "oast", "behavior", "tripwire"] as const;

/** SHIELD: AI attack agents — the kind and reason an `ai_attack_agent` event keeps; a value outside the lists is dropped, the event kept. */
export function raspAttackAgentAttrs(attack: string, raw: Attrs): Attrs {
	if (attack !== "ai_attack_agent") return {};
	const A = RASP_EVENT_ATTRS;
	const out: Attrs = {};
	const kind = oneOf(RASP_CLIENT_KINDS, raw[A.clientKind]);
	if (kind) out[A.clientKind] = kind;
	const reason = oneOf(RASP_AGENT_REASONS, raw[A.agentReason]);
	if (reason) out[A.agentReason] = reason;
	return out;
}

/** SHIELD: uploads — the attack types whose events may carry upload attributes. */
export const RASP_UPLOAD_ATTACKS: ReadonlySet<string> = new Set(["malicious_upload", "upload_backdoor"]);
export const RASP_UPLOAD_ENGINES = ["builtin", "custom", "clamav", "reputation", "policy"] as const;
const UPLOAD_WORD = /^[a-z0-9_]{1,16}$/;
const UPLOAD_EXT = /^[a-z0-9]{1,10}$/;
const UPLOAD_SHA = /^[0-9a-f]{64}$/;
const UPLOAD_SIGNATURE = /^[A-Za-z0-9._:/-]{1,128}$/;

/**
 * SHIELD: uploads — the upload attributes an event may keep. Each that does
 * not have its shape is dropped, the event kept; none on other attack types.
 */
export function raspUploadAttrs(attack: string, raw: Attrs): Attrs {
	if (!RASP_UPLOAD_ATTACKS.has(attack)) return {};
	const A = RASP_EVENT_ATTRS;
	const out: Attrs = {};
	const keep = (key: string, shape: RegExp) => {
		const v = text(raw[key]);
		if (v && shape.test(v)) out[key] = v;
	};
	keep(A.uploadType, UPLOAD_WORD);
	keep(A.uploadKind, UPLOAD_WORD);
	keep(A.uploadExt, UPLOAD_EXT);
	keep(A.uploadSha256, UPLOAD_SHA);
	keep(A.uploadSignature, UPLOAD_SIGNATURE);
	const engine = oneOf(RASP_UPLOAD_ENGINES, raw[A.uploadEngine]);
	if (engine) out[A.uploadEngine] = engine;
	const size = Number(text(raw[A.uploadSize]) || NaN);
	if (Number.isSafeInteger(size) && size >= 0) out[A.uploadSize] = size;
	const dest = text(raw[A.uploadDest]);
	if (attack === "upload_backdoor" && dest && dest.length <= RASP_LIMITS_EVENT.target && !CONTROL.test(dest)) out[A.uploadDest] = dest;
	if (text(raw[A.uploadAction]) === "quarantined") out[A.uploadAction] = "quarantined";
	return out;
}

export const RASP_COMPONENT_ATTRS = {
	app: "shield360.rasp.app",
	ecosystem: "shield360.rasp.component.ecosystem",
	name: "shield360.rasp.component.name",
	version: "shield360.rasp.component.version",
} as const;

export const RASP_LIMITS_EVENT = {
	route: 256,
	inputKey: 128,
	sink: 64,
	snippet: 64,
	/** SHIELD: attack evidence — the most of the input and of the operation an event carries (the SDKs cut first and mark it). */
	payload: 2048,
	operation: 4096,
	target: 256,
	maxCount: 100_000,
} as const;

export const EVENT_ID = /^[a-f0-9]{32}$/;
const RULE_TAIL = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
// A dotted name: `pg.query`, `child_process.exec`, `System.Data.SqlClient.SqlCommand.ExecuteReader`.
export const SINK = /^[A-Za-z_][A-Za-z0-9_]*(?:[.:/][A-Za-z0-9_]+)*$/;
// A location: `query.id`, `body.user.name`, `header.user-agent`, `model.tool.sql`, `body.items[0]`.
export const INPUT_KEY = /^[A-Za-z0-9_][A-Za-z0-9_.\-[\]]*$/;
// A route template: printable, no spaces, quotes, angle brackets or backslashes.
export const ROUTE = /^\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]*$/;
export const METHOD = /^[A-Z]{3,10}$/;
export const FRAMEWORK = /^[A-Za-z0-9][A-Za-z0-9._/@-]{0,31}$/;
const CVE = /^CVE-\d{4}-\d{4,7}$/;
export const CONFIG_VERSION = /^(?:local|[A-Za-z0-9._-]{1,64})$/;
// Package names as each ecosystem writes them: npm (`@scope/name`), PyPI, Go module paths, NuGet ids,
// Maven `groupId:artifactId`, Packagist `vendor/name` and crates.
const PACKAGE = /^[A-Za-z0-9@_][A-Za-z0-9@/._+~:-]{0,213}$/;
const VERSION = /^v?[0-9A-Za-z][0-9A-Za-z.+_~-]{0,63}$/;

/** SHIELD: RASP allow-list targets — the rules whose events may carry a target, and the SQL dialects. */
export const RASP_TARGET_RULES: ReadonlySet<string> = new Set(["shell_spawn.shell", "outbound.not_allowed", "path.outside_root"]);
export const RASP_SQL_DIALECTS = ["mysql", "postgres", "sqlite", "mssql", "oracle", "db2", "generic"] as const;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * A reported target as it may be stored, or "" when it may not: only on the
 * allow-list rules, at most 256 characters, no control characters. Never cut
 * (a cut host or directory is another one); a bad target is dropped, the
 * event kept.
 */
export function raspTargetOf(rule: string, value: unknown): string {
	if (!RASP_TARGET_RULES.has(rule) || typeof value !== "string") return "";
	const v = value.trim();
	return v && v.length <= RASP_LIMITS_EVENT.target && !CONTROL.test(v) ? v : "";
}

type Attrs = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null => {
	const v = text(value);
	return (values as readonly string[]).includes(v) ? (v as T) : null;
};
const optional = (value: unknown, shape: RegExp, max: number): string | null => {
	const v = text(value);
	if (!v) return "";
	return v.length <= max && shape.test(v) ? v : null;
};

/** Whether a rule id belongs to the attack type (`sqli.userinput` to sql_injection). */
export function ruleBelongsTo(rule: string, attack: RaspAttackType): boolean {
	const prefix = `${RULE_PREFIX[attack]}.`;
	return rule.startsWith(prefix) && RULE_TAIL.test(rule.slice(prefix.length));
}

/**
 * SHIELD: attack evidence — reported content as far as it may go on: a
 * string, cut a little past its bound (masking at ingest may need the
 * lookahead; the stored value is bounded there). "" when there is none.
 */
function evidenceOf(value: unknown, max: number): string {
	if (typeof value !== "string" || !value.trim()) return "";
	return value.slice(0, max + 256);
}

export type CheckedRaspEvent = { ok: true; attrs: Attrs } | { ok: false; reason: string };

/**
 * An event's attributes as they may be stored, or why not. The app is the
 * record's, else the resource's service.name, checked like every app name.
 */
export function checkRaspEvent(raw: Attrs, resource: Attrs): CheckedRaspEvent {
	const A = RASP_EVENT_ATTRS;
	const app = firstAppName(raw[A.app], resource["service.name"]);
	if (!app) return { ok: false, reason: "app" };
	const attack = oneOf(RASP_ATTACK_TYPES, raw[A.attack]);
	if (!attack) return { ok: false, reason: "attack" };
	const rule = text(raw[A.rule]);
	if (!ruleBelongsTo(rule, attack)) return { ok: false, reason: "rule" };
	const decision = oneOf(RASP_DECISIONS, raw[A.decision]);
	if (!decision || (decision === "blocked" && NEVER_BLOCKS.has(attack))) return { ok: false, reason: "decision" };
	const mode = raw[A.mode] === undefined ? (decision === "blocked" ? "block" : "monitor") : oneOf(RASP_EVENT_MODES, raw[A.mode]);
	if (!mode || (decision === "blocked" && mode !== "block")) return { ok: false, reason: "mode" };
	const sink = optional(raw[A.sink], SINK, RASP_LIMITS_EVENT.sink);
	if (!sink) return { ok: false, reason: "sink" };
	const route = optional(raw[A.route], ROUTE, RASP_LIMITS_EVENT.route);
	if (route === null) return { ok: false, reason: "route" };
	const inputKey = optional(raw[A.inputKey], INPUT_KEY, RASP_LIMITS_EVENT.inputKey);
	if (inputKey === null) return { ok: false, reason: "input_key" };
	const source = raw[A.source] === undefined || raw[A.source] === "" ? "" : oneOf(RASP_SOURCES, raw[A.source]);
	if (source === null) return { ok: false, reason: "source" };
	const language = raw[A.language] === undefined || raw[A.language] === "" ? "" : oneOf(RASP_LANGUAGES, raw[A.language]);
	if (language === null) return { ok: false, reason: "language" };
	const method = optional(text(raw[A.method]).toUpperCase(), METHOD, 10);
	const framework = optional(raw[A.framework], FRAMEWORK, 32);
	const cve = optional(raw[A.cve], CVE, 20);
	const configVersion = optional(raw[A.configVersion], CONFIG_VERSION, 64);
	if (method === null || framework === null || cve === null || configVersion === null) return { ok: false, reason: "attributes" };
	const rawId = text(raw[A.eventId]).toLowerCase();
	const eventId = EVENT_ID.test(rawId) ? rawId : "";
	if (!eventId) return { ok: false, reason: "event_id" };
	const count = Number(raw[A.count] ?? 1);
	const snippet = typeof raw[A.snippet] === "string" ? (raw[A.snippet] as string).slice(0, RASP_LIMITS_EVENT.snippet) : "";
	const target = raspTargetOf(rule, raw[A.target]);
	// SHIELD: attack evidence — content cut to its bound here; masked, gated and marked at ingest (retention/events.ts).
	const payload = evidenceOf(raw[A.payload], RASP_LIMITS_EVENT.payload);
	const operation = evidenceOf(raw[A.operation], RASP_LIMITS_EVENT.operation);
	const location = text(raw[A.location]);
	const sqlDialect = attack === "sql_injection" ? oneOf(RASP_SQL_DIALECTS, raw[A.sqlDialect]) || "" : "";
	// SHIELD: behavior profiles — a novel behavior without a valid shape is refused.
	const behavior = raspBehaviorAttrs(attack, rule, raw);
	if (!behavior.ok) return { ok: false, reason: "shape" };

	return {
		ok: true,
		attrs: {
			[A.eventId]: eventId,
			[A.app]: app,
			[A.attack]: attack,
			[A.rule]: rule,
			[A.decision]: decision,
			[A.mode]: mode,
			[A.sink]: sink,
			[A.source]: source,
			[A.inputKey]: inputKey,
			[A.route]: route,
			[A.method]: method,
			[A.framework]: framework,
			[A.cve]: cve,
			[A.configVersion]: configVersion,
			[A.language]: language,
			[A.count]: Number.isInteger(count) && count >= 1 ? Math.min(count, RASP_LIMITS_EVENT.maxCount) : 1,
			...(snippet ? { [A.snippet]: snippet } : {}),
			...(target ? { [A.target]: target } : {}),
			...(payload ? { [A.payload]: payload } : {}),
			...(operation ? { [A.operation]: operation } : {}),
			// A malformed location is dropped, the event kept.
			...(CODE_LOCATION.test(location) ? { [A.location]: location } : {}),
			...(sqlDialect ? { [A.sqlDialect]: sqlDialect } : {}),
			// A malformed id is dropped, the event kept.
			...checkedTraceAttrs(raw, "shield360.rasp."),
			// SHIELD: uploads — what the file was; a value without the contract's shape is dropped.
			...raspUploadAttrs(attack, raw),
			// SHIELD: AI attack agents — the client kind and mark reason.
			...raspAttackAgentAttrs(attack, raw),
			// SHIELD: behavior profiles — the shape and profile version.
			...behavior.attrs,
		},
	};
}

export type CheckedComponent = { ok: true; attrs: Attrs } | { ok: false; reason: string };

/** A component report (names and versions only), or why not. */
export function checkRaspComponent(raw: Attrs, resource: Attrs): CheckedComponent {
	const A = RASP_COMPONENT_ATTRS;
	const app = firstAppName(raw[A.app], resource["service.name"]);
	if (!app) return { ok: false, reason: "app" };
	const ecosystem = oneOf(RASP_ECOSYSTEMS, raw[A.ecosystem]);
	if (!ecosystem) return { ok: false, reason: "ecosystem" };
	const name = text(raw[A.name]);
	const version = text(raw[A.version]);
	if (!PACKAGE.test(name)) return { ok: false, reason: "name" };
	if (!VERSION.test(version)) return { ok: false, reason: "version" };
	return { ok: true, attrs: { [A.app]: app, [A.ecosystem]: ecosystem, [A.name]: name, [A.version]: version } };
}

/** SHIELD: RASP decision queue — whether a value is a route template as events carry it. */
export const isRaspRouteTemplate = (value: string): boolean => value.length <= RASP_LIMITS_EVENT.route && ROUTE.test(value);
