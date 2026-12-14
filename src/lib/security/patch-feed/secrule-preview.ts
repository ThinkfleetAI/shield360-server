import type { PatchFeedSample } from "./types";

// SHIELD: virtual patching — a preview of what an Edge rule pack matches,
// for the drafts the Known CVEs screen reviews (draft-tests.ts) on a server
// that cannot run Coraza itself. Pure and bounded.
//
// It reads a subset of SecLang the way Coraza does: one SecRule or SecAction
// per string; the request variables a sample can carry (method, URI, path,
// query, arguments from the query and from a urlencoded or JSON body, headers,
// cookies, the raw body, multipart fields and upload file names), selectors, exclusions (!VAR:x) and counts (&VAR);
// the common operators (@rx, @contains, @containsWord, @streq, @beginsWith,
// @endsWith, @within, @pm, the numeric ones), negation, and the common
// transformations. Anything else (a variable, operator, transformation or
// action it does not know, a macro, a regex JavaScript cannot read) is
// "unsupported": never counted as a pass. Coraza's own regex engine (RE2) and
// body processors differ in corners, so a preview pass is not a Coraza pass;
// the pack tests (cli/cmd/shield360-packtest) are, and Edge drops a pack that
// does not compile on its own (pack_isolation.go).

export type PreviewOutcome = { matched: boolean } | { unsupported: string };

type Value = { name: string; value: string };

const MAX_VALUES = 500;
const MAX_TEXT = 64 * 1024;

const lower = (s: string) => s.toLowerCase();

function decodeComponent(s: string): string {
	try {
		return decodeURIComponent(s.replace(/\+/g, " "));
	} catch {
		return s;
	}
}

function parseQuery(q: string): Value[] {
	if (!q) return [];
	return q
		.split("&")
		.filter(Boolean)
		.slice(0, MAX_VALUES)
		.map((pair) => {
			const i = pair.indexOf("=");
			return i < 0 ? { name: decodeComponent(pair), value: "" } : { name: decodeComponent(pair.slice(0, i)), value: decodeComponent(pair.slice(i + 1)) };
		});
}

/** JSON body arguments as Coraza's JSON body processor names them: json.a.b, arrays by index. */
function jsonArgs(body: string): Value[] | null {
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		return null;
	}
	const out: Value[] = [];
	const walk = (v: unknown, name: string, depth: number) => {
		if (out.length >= MAX_VALUES || depth > 20) return;
		if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${name}.${i}`, depth + 1));
		else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${name}.${k}`, depth + 1);
		else out.push({ name, value: v === null ? "" : String(v) });
	};
	walk(raw, "json", 0);
	return out;
}

/**
 * A multipart/form-data body as Coraza's multipart processor reads it: each
 * field part is a post argument, each file part a FILES entry (its field name
 * and file name). null when the boundary is missing.
 */
function multipartParts(body: string, contentType: string): { fields: Value[]; files: Value[] } | null {
	const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
	const boundary = m?.[1] ?? m?.[2];
	if (!boundary) return null;
	const fields: Value[] = [];
	const files: Value[] = [];
	for (const raw of body.split(`--${boundary}`).slice(1)) {
		if (raw.startsWith("--") || fields.length + files.length >= MAX_VALUES) break;
		const part = raw.replace(/^\r?\n/, "");
		const end = part.search(/\r?\n\r?\n/);
		if (end < 0) continue;
		const head = part.slice(0, end);
		const content = part.slice(end).replace(/^\r?\n\r?\n/, "").replace(/\r?\n$/, "");
		const disposition = /content-disposition:[^\r\n]*/i.exec(head)?.[0] ?? "";
		const name = /\bname="((?:[^"\\]|\\.)*)"/i.exec(disposition)?.[1];
		if (name === undefined) continue;
		const filename = /\bfilename="((?:[^"\\]|\\.)*)"/i.exec(disposition)?.[1];
		if (filename === undefined) fields.push({ name, value: content });
		else files.push({ name, value: filename.replace(/\\(.)/g, "$1") });
	}
	return { fields, files };
}

function headerOf(headers: Record<string, string>, name: string): string | undefined {
	const key = Object.keys(headers).find((k) => lower(k) === name);
	return key === undefined ? undefined : headers[key];
}

/** The variables of one sample request. */
export function sampleVariables(sample: PatchFeedSample): Map<string, Value[]> {
	const method = sample.method ?? (sample.body ? "POST" : "GET");
	const uri = sample.path;
	const q = uri.indexOf("?");
	const path = q < 0 ? uri : uri.slice(0, q);
	const query = q < 0 ? "" : uri.slice(q + 1);
	const body = (sample.body ?? "").slice(0, MAX_TEXT);
	const headers: Record<string, string> = { Host: "example.com", ...(sample.headers ?? {}) };
	if (body && headerOf(headers, "content-length") === undefined) headers["Content-Length"] = String(Buffer.byteLength(body));
	const contentType = lower(headerOf(headers, "content-type") ?? "");
	const get = parseQuery(query);
	// The boundary is case-sensitive, so it is read from the header as sent.
	const multipart = body && contentType.includes("multipart/form-data") ? multipartParts(body, headerOf(headers, "content-type") ?? "") : null;
	const files = multipart?.files ?? [];
	const post = body ? (contentType.includes("json") ? (jsonArgs(body) ?? []) : contentType.includes("x-www-form-urlencoded") ? parseQuery(body) : (multipart?.fields ?? [])) : [];
	const headerValues = Object.entries(headers).map(([name, value]) => ({ name: lower(name), value }));
	const cookie = headerOf(headers, "cookie") ?? "";
	const cookies = cookie
		.split(";")
		.map((c) => c.trim())
		.filter(Boolean)
		.map((c) => {
			const i = c.indexOf("=");
			return i < 0 ? { name: c, value: "" } : { name: c.slice(0, i), value: c.slice(i + 1) };
		});
	const one = (name: string, value: string): Value[] => [{ name, value }];
	const names = (list: Value[], prefix: string) => list.map((v) => ({ name: prefix, value: v.name }));
	return new Map<string, Value[]>([
		["REQUEST_METHOD", one("REQUEST_METHOD", method)],
		["REQUEST_URI", one("REQUEST_URI", uri)],
		["REQUEST_URI_RAW", one("REQUEST_URI_RAW", uri)],
		["REQUEST_FILENAME", one("REQUEST_FILENAME", path)],
		["REQUEST_BASENAME", one("REQUEST_BASENAME", path.slice(path.lastIndexOf("/") + 1))],
		["QUERY_STRING", one("QUERY_STRING", query)],
		["REQUEST_LINE", one("REQUEST_LINE", `${method} ${uri} HTTP/1.1`)],
		["REQUEST_PROTOCOL", one("REQUEST_PROTOCOL", "HTTP/1.1")],
		["REQUEST_BODY", body ? one("REQUEST_BODY", body) : []],
		["REQUEST_BODY_LENGTH", one("REQUEST_BODY_LENGTH", String(Buffer.byteLength(body)))],
		["ARGS_GET", get],
		["ARGS_POST", post],
		["ARGS", [...get, ...post]],
		["ARGS_GET_NAMES", names(get, "ARGS_GET_NAMES")],
		["ARGS_POST_NAMES", names(post, "ARGS_POST_NAMES")],
		["ARGS_NAMES", names([...get, ...post], "ARGS_NAMES")],
		["REQUEST_HEADERS", headerValues],
		["REQUEST_HEADERS_NAMES", names(headerValues, "REQUEST_HEADERS_NAMES")],
		["REQUEST_COOKIES", cookies],
		["REQUEST_COOKIES_NAMES", names(cookies, "REQUEST_COOKIES_NAMES")],
		["FILES", files],
		["FILES_NAMES", names(files, "FILES_NAMES")],
	]);
}

// ---------------------------------------------------------------- parsing

class Unsupported extends Error {}
const unsupported = (why: string): never => {
	throw new Unsupported(why);
};

/** A double-quoted argument starting at `i`: its text (escapes kept as SecLang reads them) and the index after it. */
function quoted(s: string, i: number): { text: string; next: number } {
	if (s[i] !== '"') unsupported("syntax");
	let out = "";
	let j = i + 1;
	while (j < s.length) {
		const c = s[j];
		if (c === "\\" && s[j + 1] === '"') {
			out += '"';
			j += 2;
			continue;
		}
		if (c === '"') return { text: out, next: j + 1 };
		out += c;
		j++;
	}
	return unsupported("syntax");
}

const skipSpace = (s: string, i: number) => {
	while (i < s.length && /\s/.test(s[i])) i++;
	return i;
};

export type ParsedRule = { variables: string; operator: string | null; actions: string[] };

/** Splits the actions on commas outside single quotes. */
export function splitActions(actions: string): string[] {
	const out: string[] = [];
	let cur = "";
	let inQuote = false;
	for (let i = 0; i < actions.length; i++) {
		const c = actions[i];
		if (c === "\\" && inQuote && i + 1 < actions.length) {
			cur += c + actions[i + 1];
			i++;
			continue;
		}
		if (c === "'") inQuote = !inQuote;
		if (c === "," && !inQuote) {
			if (cur.trim()) out.push(cur.trim());
			cur = "";
			continue;
		}
		cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

export function parseRule(rule: string): ParsedRule {
	if (rule.startsWith("SecAction ")) {
		const a = quoted(rule, skipSpace(rule, "SecAction ".length));
		return { variables: "", operator: null, actions: splitActions(a.text) };
	}
	if (!rule.startsWith("SecRule ")) return unsupported("directive");
	let i = skipSpace(rule, "SecRule ".length);
	let variables: string;
	if (rule[i] === '"') {
		const v = quoted(rule, i);
		variables = v.text;
		i = v.next;
	} else {
		const start = i;
		while (i < rule.length && !/\s/.test(rule[i])) i++;
		variables = rule.slice(start, i);
	}
	const op = quoted(rule, skipSpace(rule, i));
	i = skipSpace(rule, op.next);
	const actions = i < rule.length ? quoted(rule, i).text : "";
	return { variables, operator: op.text, actions: splitActions(actions) };
}

// ---------------------------------------------------------------- variables

const KNOWN_COLLECTIONS = new Set([
	"REQUEST_METHOD",
	"REQUEST_URI",
	"REQUEST_URI_RAW",
	"REQUEST_FILENAME",
	"REQUEST_BASENAME",
	"QUERY_STRING",
	"REQUEST_LINE",
	"REQUEST_PROTOCOL",
	"REQUEST_BODY",
	"REQUEST_BODY_LENGTH",
	"ARGS",
	"ARGS_GET",
	"ARGS_POST",
	"ARGS_NAMES",
	"ARGS_GET_NAMES",
	"ARGS_POST_NAMES",
	"REQUEST_HEADERS",
	"REQUEST_HEADERS_NAMES",
	"REQUEST_COOKIES",
	"REQUEST_COOKIES_NAMES",
	"FILES",
	"FILES_NAMES",
]);

type VarSpec = { negate: boolean; count: boolean; collection: string; selector: string | RegExp | null };

function varSpec(raw: string): VarSpec {
	let s = raw.trim();
	const negate = s.startsWith("!");
	if (negate) s = s.slice(1);
	const count = s.startsWith("&");
	if (count) s = s.slice(1);
	const colon = s.indexOf(":");
	const collection = (colon < 0 ? s : s.slice(0, colon)).toUpperCase();
	if (!KNOWN_COLLECTIONS.has(collection)) unsupported(`variable ${collection.slice(0, 40)}`);
	let selector: VarSpec["selector"] = null;
	if (colon >= 0) {
		let sel = s.slice(colon + 1);
		if (sel.startsWith("'") && sel.endsWith("'") && sel.length >= 2) sel = sel.slice(1, -1);
		if (sel.startsWith("/") && sel.endsWith("/") && sel.length >= 2) selector = toRegExp(sel.slice(1, -1), "i");
		else selector = lower(sel);
	}
	return { negate, count, collection, selector };
}

const selects = (v: Value, sel: VarSpec["selector"]) => sel === null || (typeof sel === "string" ? lower(v.name) === sel : sel.test(v.name));

/** The values the rule's variables name, after exclusions; a count is one value. */
function resolveVariables(variables: string, vars: Map<string, Value[]>): Value[] {
	const specs = variables
		.split("|")
		.filter((s) => s.trim())
		.map(varSpec);
	const out: Value[] = [];
	for (const spec of specs.filter((s) => !s.negate)) {
		const all = (vars.get(spec.collection) ?? []).filter((v) => selects(v, spec.selector));
		const kept = all.filter((v) => !specs.some((x) => x.negate && x.collection === spec.collection && selects(v, x.selector)));
		if (spec.count) out.push({ name: `&${spec.collection}`, value: String(kept.length) });
		else out.push(...kept);
	}
	return out.slice(0, MAX_VALUES);
}

// ---------------------------------------------------------------- operators

const regexCache = new Map<string, RegExp>();

/** A Go (RE2) pattern as a JavaScript RegExp: leading inline flags become flags; anything JavaScript reads differently is unsupported. */
export function toRegExp(pattern: string, extraFlags = ""): RegExp {
	const key = `${extraFlags}\u0000${pattern}`;
	const hit = regexCache.get(key);
	if (hit) return hit;
	let p = pattern;
	let flags = extraFlags;
	const lead = /^\(\?([imsU]+)\)/.exec(p);
	if (lead) {
		if (lead[1].includes("U")) unsupported("regex flag U");
		for (const f of lead[1]) if (!flags.includes(f)) flags += f;
		p = p.slice(lead[0].length);
	}
	if (/\(\?[a-zA-Z-]+[):]/.test(p)) unsupported("inline regex flags");
	p = p.replace(/\(\?P</g, "(?<").replace(/\\A/g, "^").replace(/\\z/g, "$");
	if (/\\Q|\\E|\[\[:/.test(p)) unsupported("regex syntax");
	let re: RegExp;
	try {
		re = new RegExp(p, flags);
	} catch {
		try {
			re = new RegExp(p, `${flags}u`);
		} catch {
			return unsupported("regex syntax");
		}
	}
	if (regexCache.size > 256) regexCache.clear();
	regexCache.set(key, re);
	return re;
}

type Operator = { negate: boolean; test: (value: string) => boolean };

function operatorOf(raw: string): Operator {
	let s = raw;
	let negate = false;
	if (s.startsWith("!")) {
		negate = true;
		s = s.slice(1);
	}
	if (s.includes("%{")) unsupported("macro");
	if (!s.startsWith("@")) {
		const re = toRegExp(s);
		return { negate, test: (v) => re.test(v) };
	}
	const space = s.indexOf(" ");
	const name = (space < 0 ? s.slice(1) : s.slice(1, space)).toLowerCase();
	const arg = space < 0 ? "" : s.slice(space + 1);
	const num = (v: string) => (/^-?\d+$/.test(v.trim()) ? Number(v.trim()) : 0);
	switch (name) {
		case "rx": {
			const re = toRegExp(arg);
			return { negate, test: (v) => re.test(v) };
		}
		case "contains":
			return { negate, test: (v) => v.includes(arg) };
		case "containsword": {
			const re = new RegExp(`(?:^|\\W)${arg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\W|$)`);
			return { negate, test: (v) => re.test(v) };
		}
		case "streq":
			return { negate, test: (v) => v === arg };
		case "beginswith":
			return { negate, test: (v) => v.startsWith(arg) };
		case "endswith":
			return { negate, test: (v) => v.endsWith(arg) };
		case "within":
			return { negate, test: (v) => v !== "" && arg.includes(v) };
		case "pm": {
			const phrases = arg.split(/\s+/).filter(Boolean).map(lower);
			return { negate, test: (v) => phrases.some((p) => lower(v).includes(p)) };
		}
		case "eq":
			return { negate, test: (v) => num(v) === num(arg) };
		case "ge":
			return { negate, test: (v) => num(v) >= num(arg) };
		case "gt":
			return { negate, test: (v) => num(v) > num(arg) };
		case "le":
			return { negate, test: (v) => num(v) <= num(arg) };
		case "lt":
			return { negate, test: (v) => num(v) < num(arg) };
		case "unconditionalmatch":
			return { negate, test: () => true };
		case "nomatch":
			return { negate, test: () => false };
		default:
			return unsupported(`operator @${name.slice(0, 30)}`);
	}
}

// ---------------------------------------------------------------- transformations

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function urlDecode(s: string, uni: boolean): string {
	let out = s.replace(/\+/g, " ");
	if (uni) out = out.replace(/%u([0-9a-fA-F]{4})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
	return out.replace(/%([0-9a-fA-F]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function normalizePath(s: string, win: boolean): string {
	const p = win ? s.replace(/\\/g, "/") : s;
	const parts: string[] = [];
	for (const seg of p.split("/")) {
		if (seg === "..") parts.pop();
		else if (seg !== "." && !(seg === "" && parts.length && parts[parts.length - 1] === "")) parts.push(seg);
	}
	return parts.join("/");
}

const TRANSFORMS: Record<string, (s: string) => string> = {
	lowercase: lower,
	uppercase: (s) => s.toUpperCase(),
	urldecode: (s) => urlDecode(s, false),
	urldecodeuni: (s) => urlDecode(s, true),
	htmlentitydecode: (s) =>
		s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (m, e: string) =>
			e.startsWith("#x") ? String.fromCharCode(parseInt(e.slice(2), 16)) : e.startsWith("#") ? String.fromCharCode(Number(e.slice(1))) : (ENTITIES[lower(e)] ?? m)
		),
	compresswhitespace: (s) => s.replace(/[\s ]+/g, " "),
	removewhitespace: (s) => s.replace(/[\s ]+/g, ""),
	removenulls: (s) => s.replace(/\u0000/g, ""),
	trim: (s) => s.trim(),
	trimleft: (s) => s.replace(/^\s+/, ""),
	trimright: (s) => s.replace(/\s+$/, ""),
	normalizepath: (s) => normalizePath(s, false),
	normalisepath: (s) => normalizePath(s, false),
	normalizepathwin: (s) => normalizePath(s, true),
	normalisepathwin: (s) => normalizePath(s, true),
	base64decode: (s) => Buffer.from(s, "base64").toString("latin1"),
	hexdecode: (s) => (/^(?:[0-9a-fA-F]{2})*$/.test(s) ? Buffer.from(s, "hex").toString("latin1") : s),
	length: (s) => String(s.length),
};

/** Actions that do not change what a rule matches. */
const INERT = new Set(["id", "phase", "msg", "tag", "severity", "log", "nolog", "auditlog", "noauditlog", "pass", "deny", "drop", "block", "status", "capture", "rev", "ver", "maturity", "accuracy", "logdata", "setvar", "t", "multimatch"]);

function actionName(a: string): string {
	const i = a.indexOf(":");
	return lower(i < 0 ? a : a.slice(0, i)).trim();
}

/** Whether one rule matches one sample, or why that cannot be told here. */
export function previewRule(rule: string, vars: Map<string, Value[]>): PreviewOutcome {
	try {
		const parsed = parseRule(rule);
		const transforms: ((s: string) => string)[] = [];
		let multiMatch = false;
		for (const a of parsed.actions) {
			const name = actionName(a);
			if (!INERT.has(name)) unsupported(`action ${name.slice(0, 30)}`);
			if (name === "multimatch") multiMatch = true;
			if (name !== "t") continue;
			const t = lower(a.slice(2).trim());
			if (t === "none") transforms.length = 0;
			else if (TRANSFORMS[t]) transforms.push(TRANSFORMS[t]);
			else unsupported(`transformation ${t.slice(0, 30)}`);
		}
		if (parsed.operator === null) return { matched: true };
		const op = operatorOf(parsed.operator);
		const check = (v: string) => op.test(v) !== op.negate;
		const values = resolveVariables(parsed.variables, vars);
		for (const v of values) {
			let text = v.value.slice(0, MAX_TEXT);
			if (multiMatch && check(text)) return { matched: true };
			for (const t of transforms) {
				text = t(text);
				if (multiMatch && check(text)) return { matched: true };
			}
			if (!multiMatch && check(text)) return { matched: true };
		}
		return { matched: false };
	} catch (err) {
		if (err instanceof Unsupported) return { unsupported: err.message };
		return { unsupported: "error" };
	}
}

/** Whether a pack matches a sample: any of its rules matches; unsupported when none does and one could not be read. */
export function previewPack(rules: string[], sample: PatchFeedSample): PreviewOutcome {
	const vars = sampleVariables(sample);
	let why: string | null = null;
	for (const rule of rules) {
		const r = previewRule(rule, vars);
		if ("matched" in r && r.matched) return r;
		if ("unsupported" in r && !why) why = r.unsupported;
	}
	return why ? { unsupported: why } : { matched: false };
}
