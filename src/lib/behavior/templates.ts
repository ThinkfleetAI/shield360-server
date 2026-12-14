import { createHash } from "crypto";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { maskText } from "@/lib/platform/retention/sensitive";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";

// SHIELD: behavior engine — log templates. A log line becomes its shape: the
// words that stay the same from one record to the next, with every value that
// varies (numbers, ids, addresses, quoted strings, URLs, paths) replaced by a
// placeholder. "Payment 4411 failed for user 9f2c… after 3021ms" and
// "Payment 87 failed for user 1ab0… after 12ms" are one template:
// "Payment <num> failed for user <id> after <num>ms".
//
// Data minimisation: credentials (cookies, authorization headers, auth
// tokens, values of secret-named keys) are removed first, then secrets
// (ingest's own patterns) and personal data (emails, phones, cards, …) are
// masked, then the variable parts are
// replaced, then the line is clipped. Only the template and its hash are ever
// stored; the raw body is read, normalised in memory and dropped.

export const TEMPLATE_MAX_CHARS = 200;
/** Characters of a body read before normalising; the rest is never looked at. */
export const BODY_SCAN_CHARS = 512;

/**
 * Credentials, removed before anything else: whatever follows a cookie or
 * authorization header to the end of its value, an auth scheme's token, and
 * the value of any key named like a secret. Ingest's secret patterns catch
 * known token shapes; these catch the short, alphabetic and unknown ones by
 * where they sit.
 */
const SECRET_NAME = "[\\w.-]*(?:pass(?:word|wd)?|secret|token|api[-_]?key|auth|cookie|session|sid|credential|private[-_]?key|signature)[\\w.-]*";
const CREDENTIALS: [RegExp, string][] = [
	[/\b(set-cookie|cookie)\s*[:=]\s*[^\n]*/gi, "$1: <secret>"],
	[/\b((?:proxy-)?authorization)\s*[:=]\s*[^\n,;]*/gi, "$1: <secret>"],
	[/\b(bearer|basic|digest|negotiate)\s+[^\s,;"']+/gi, "$1 <secret>"],
	[new RegExp(`\\b(${SECRET_NAME})(\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;&]+)`, "gi"), "$1$2<secret>"],
];

/** Values that can never be personal data, replaced before masking so the masker does not split them. */
const FIRST: [RegExp, string][] = [
	// URLs before paths and hosts, so a whole URL is one placeholder.
	[/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, "<url>"],
	[/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>"],
	// Dates and times before anything that reads digits and colons.
	[/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, "<time>"],
	[/\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b/g, "<time>"],
];

const RULES: [RegExp, string][] = [
	[/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "<email>"],
	[/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, "<ip>"],
	[/\b(?:[0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}\b/gi, "<ip>"],
	// Long hex or base64-ish tokens (hashes, trace ids, keys).
	[/\b(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{16,}\b/g, "<id>"],
	[/\b0x[0-9a-f]+\b/gi, "<hex>"],
	[/\b[0-9a-f]{8,}\b/gi, "<hex>"],
	// Quoted values.
	[/"[^"\n]{0,200}"/g, "<str>"],
	[/'[^'\n]{0,200}'/g, "<str>"],
	// File paths with two or more segments.
	[/(?:\/[\w.@-]+){2,}\/?/g, "<path>"],
	// Numbers, with units left attached ("3021ms" -> "<num>ms").
	[/[-+]?\b\d+(?:[.,]\d+)*/g, "<num>"],
];

/**
 * SHIELD: detections from logs — the same template, as ClickHouse SQL over
 * `expr`, so a detection rule can filter on a record's template inside the
 * query without the raw body ever leaving it. The rules above are written in
 * the subset RE2 runs, with two exceptions RE2 cannot express: the long-token
 * rule looks ahead (in SQL any run of 24 or more token characters is a
 * placeholder), and runs of one placeholder are left as they are. Ingest's
 * JavaScript secret and personal-data maskers (maskText,
 * redactSecretsForStorage) have no SQL form; the credential rules run first
 * either way, and the stored body has already been through the SDK's
 * masking contract (sdk/rasp/README.md "Masking (normative)").
 */
export function logTemplateSql(expr: string): string {
	const re2 = (pattern: RegExp) => (pattern.source.includes("(?=") ? "\\b[A-Za-z0-9_-]{24,}\\b" : `${pattern.flags.includes("i") ? "(?i)" : ""}${pattern.source}`);
	const literal = (value: string) => `'${escapeClickHouseString(value)}'`;
	const space = literal("\\s+");
	let sql = `replaceRegexpAll(substring(${expr}, 1, ${BODY_SCAN_CHARS}), ${space}, ' ')`;
	for (const [pattern, placeholder] of [...CREDENTIALS, ...FIRST, ...RULES]) {
		sql = `replaceRegexpAll(${sql}, ${literal(re2(pattern))}, ${literal(placeholder.replace(/\$(\d)/g, "\\$1"))})`;
	}
	return `substring(trimBoth(replaceRegexpAll(${sql}, ${space}, ' ')), 1, ${TEMPLATE_MAX_CHARS})`;
}

/** The template of one log body; empty when nothing is left. */
export function normalizeLogTemplate(body: string): string {
	if (typeof body !== "string" || !body) return "";
	let text = body.slice(0, BODY_SCAN_CHARS).replace(/\s+/g, " ").trim();
	for (const [pattern, placeholder] of CREDENTIALS) text = text.replace(pattern, placeholder);
	for (const [pattern, placeholder] of FIRST) text = text.replace(pattern, placeholder);
	text = maskText(redactSecretsForStorage(text));
	for (const [pattern, placeholder] of RULES) text = text.replace(pattern, placeholder);
	// Runs of the same placeholder ("<num> <num> <num>") are one.
	text = text.replace(/(<[a-z]+>)(?:[\s,;:]*\1)+/g, "$1");
	return text.replace(/\s+/g, " ").trim().slice(0, TEMPLATE_MAX_CHARS);
}

/** A stable short id for a template within an app. */
export function templateHash(entity: string, template: string): string {
	return createHash("sha256").update(`${entity}\u0000${template}`).digest("hex").slice(0, 16);
}

export type TemplateCount = { entity: string; hash: string; template: string; count: number };

/** Sampled bodies grouped into templates per app, most frequent first. */
export function groupTemplates(rows: { entity: string; body: string }[], limitPerEntity = 50): TemplateCount[] {
	const byKey = new Map<string, TemplateCount>();
	for (const row of rows) {
		const template = normalizeLogTemplate(row.body);
		if (!template) continue;
		const hash = templateHash(row.entity, template);
		const key = `${row.entity}\u0000${hash}`;
		const hit = byKey.get(key);
		if (hit) hit.count++;
		else byKey.set(key, { entity: row.entity, hash, template, count: 1 });
	}
	const perEntity = new Map<string, TemplateCount[]>();
	for (const t of byKey.values()) {
		const list = perEntity.get(t.entity);
		if (list) list.push(t);
		else perEntity.set(t.entity, [t]);
	}
	return Array.from(perEntity.values()).flatMap((list) => list.sort((a, b) => b.count - a.count || a.hash.localeCompare(b.hash)).slice(0, limitPerEntity));
}
