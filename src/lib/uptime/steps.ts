import { RE2JS } from "re2js";
import { isValidExpectedStatus, statusMatches } from "@/lib/uptime/status";

// SHIELD: multi-step synthetics — what a multi-step API check is, checked
// from a request body, and the pure parts of running one: templates,
// variable extraction and assertions. Client-safe (no network here; the
// runner is lib/uptime/multistep.ts).
//
// A check is an ordered list of HTTP steps. Each step may pull values out
// of its response (a JSON path, a header, or an RE2 regex: linear time, so
// a customer's pattern cannot hang the runner) into variables that later
// steps use as {{name}}. Secrets are stored encrypted on the monitor and
// referenced as {{secret.NAME}} in header values and bodies only (never in a
// URL, which is shown in lists and alerts). Neither secrets nor extracted
// values are ever stored with a result or returned: a step's result keeps its
// status, timing and which assertion failed, nothing from the response.

export const STEP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type StepMethod = (typeof STEP_METHODS)[number];

export const STEP_LIMITS = Object.freeze({
	steps: 10,
	headers: 20,
	headerName: 100,
	headerValue: 2_000,
	body: 16_000,
	extractions: 10,
	assertions: 10,
	variableName: 40,
	/** An extracted value is cut to this many characters. */
	variableValue: 1_000,
	regex: 200,
	/** A regex runs over at most this much of the body. */
	regexInput: 64 * 1024,
	jsonPath: 200,
	jsonPathDepth: 16,
	expected: 500,
	stepName: 80,
	minTimeoutSeconds: 1,
	maxTimeoutSeconds: 30,
	/** The whole check, all steps together. */
	maxTotalSeconds: 120,
	secrets: 10,
	secretName: 40,
	secretValue: 4_000,
});

export type Extraction =
	| { name: string; from: "json"; path: string }
	| { name: string; from: "header"; header: string }
	| { name: string; from: "regex"; pattern: string; group: number };

export type Assertion =
	| { type: "status"; value: string }
	| { type: "latency"; maxMs: number }
	| { type: "json"; path: string; op: "equals" | "not_equals" | "contains" | "exists"; value: string }
	| { type: "header"; name: string; op: "equals" | "contains" | "exists"; value: string }
	| { type: "body"; op: "contains" | "not_contains"; value: string };

export type SyntheticStep = {
	name: string;
	method: StepMethod;
	url: string;
	headers: { name: string; value: string }[];
	body: string | null;
	timeoutSeconds: number;
	followRedirects: boolean;
	extract: Extraction[];
	assert: Assertion[];
};

/** Why a step failed, in Shield360's words. */
export type StepErrorCode =
	| "invalid_url"
	| "blocked"
	| "dns"
	| "timeout"
	| "tls"
	| "connection"
	| "redirects"
	| "assertion"
	| "extraction"
	| "variable"
	| "budget";

export type StepResult = {
	name: string;
	ok: boolean;
	statusCode: number | null;
	responseMs: number | null;
	error: StepErrorCode | null;
	/** Which assertion failed (index into the step's list) and its type. */
	failedAssertion?: { index: number; type: Assertion["type"] } | null;
	/** Steps after a failed one do not run. */
	skipped?: boolean;
};

const VAR_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,39}$/;
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,39}$/;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;
/** Headers the runner sets itself, or that would let a step reshape the connection. */
const FORBIDDEN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive", "proxy-authorization", "proxy-connection"]);
const TEMPLATE = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]{0,59})\s*\}\}/g;

export class StepInputError extends Error {
	constructor(readonly code: string, readonly step?: number) {
		super(code);
		this.name = "StepInputError";
	}
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const fail = (code: string, step?: number): never => {
	throw new StepInputError(code, step);
};

function str(v: unknown, max: number, code: string, step?: number, allowEmpty = false): string {
	if (typeof v !== "string" || v.length > max || (!allowEmpty && !v.trim())) fail(code, step);
	return v as string;
}

// ── JSON paths: $.a.b[0]["c d"] ─────────────────────────────────────────────

export type PathPart = string | number;

/** A JSON path as its parts, or null when it is not one this runner reads. */
export function parseJsonPath(path: unknown): PathPart[] | null {
	if (typeof path !== "string" || !path.startsWith("$") || path.length > STEP_LIMITS.jsonPath) return null;
	const parts: PathPart[] = [];
	let i = 1;
	while (i < path.length) {
		if (parts.length >= STEP_LIMITS.jsonPathDepth) return null;
		const ch = path[i];
		if (ch === ".") {
			const m = /^[A-Za-z_$][A-Za-z0-9_$-]*/.exec(path.slice(i + 1));
			if (!m) return null;
			parts.push(m[0]);
			i += 1 + m[0].length;
		} else if (ch === "[") {
			const index = /^\[(\d{1,6})\]/.exec(path.slice(i));
			const quoted = /^\[(?:"([^"\\]{1,100})"|'([^'\\]{1,100})')\]/.exec(path.slice(i));
			if (index) {
				parts.push(Number(index[1]));
				i += index[0].length;
			} else if (quoted) {
				parts.push(quoted[1] ?? quoted[2]);
				i += quoted[0].length;
			} else return null;
		} else return null;
	}
	return parts;
}

/** The value at a path, or undefined. Only own properties are read. */
export function readJsonPath(doc: unknown, parts: readonly PathPart[]): unknown {
	let cur: unknown = doc;
	for (const p of parts) {
		if (typeof p === "number") {
			if (!Array.isArray(cur) || p >= cur.length) return undefined;
			cur = cur[p];
		} else {
			if (!isObject(cur) || !Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
			cur = cur[p];
		}
	}
	return cur;
}

/** A JSON value as the text assertions and templates compare. */
export const jsonText = (v: unknown): string => (v === undefined ? "" : typeof v === "string" ? v : JSON.stringify(v) ?? "");

// ── Parsing a check ─────────────────────────────────────────────────────────

function parseExtraction(raw: unknown, step: number, names: Set<string>): Extraction {
	if (!isObject(raw)) return fail("extract_invalid", step);
	const name = typeof raw.name === "string" && VAR_NAME.test(raw.name) && !raw.name.startsWith("secret") ? raw.name : fail("variable_name", step);
	if (names.has(name)) fail("variable_duplicate", step);
	names.add(name);
	if (raw.from === "json") {
		if (!parseJsonPath(raw.path)) fail("json_path", step);
		return { name, from: "json", path: raw.path as string };
	}
	if (raw.from === "header") {
		const header = typeof raw.header === "string" && HEADER_NAME.test(raw.header) ? raw.header.toLowerCase() : fail("header_name", step);
		return { name, from: "header", header };
	}
	if (raw.from === "regex") {
		const pattern = str(raw.pattern, STEP_LIMITS.regex, "regex", step);
		let groups = 0;
		try {
			groups = RE2JS.compile(pattern).groupCount();
		} catch {
			fail("regex", step);
		}
		const group = raw.group === undefined ? (groups ? 1 : 0) : raw.group;
		if (typeof group !== "number" || !Number.isInteger(group) || group < 0 || group > groups) fail("regex_group", step);
		return { name, from: "regex", pattern, group: group as number };
	}
	return fail("extract_invalid", step);
}

function parseAssertion(raw: unknown, step: number): Assertion {
	if (!isObject(raw)) return fail("assert_invalid", step);
	const value = raw.value === undefined || raw.value === null ? "" : typeof raw.value === "string" && raw.value.length <= STEP_LIMITS.expected && !CONTROL.test(raw.value) ? raw.value : fail("assert_value", step);
	switch (raw.type) {
		case "status": {
			if (!isValidExpectedStatus(raw.value)) fail("assert_status", step);
			return { type: "status", value: (raw.value as string).replace(/\s+/g, "") };
		}
		case "latency": {
			const maxMs = raw.maxMs;
			if (typeof maxMs !== "number" || !Number.isInteger(maxMs) || maxMs < 1 || maxMs > STEP_LIMITS.maxTimeoutSeconds * 1000) fail("assert_latency", step);
			return { type: "latency", maxMs: maxMs as number };
		}
		case "json": {
			if (!parseJsonPath(raw.path)) fail("json_path", step);
			const op = raw.op ?? "equals";
			if (op !== "equals" && op !== "not_equals" && op !== "contains" && op !== "exists") fail("assert_op", step);
			return { type: "json", path: raw.path as string, op: op as "equals", value };
		}
		case "header": {
			const name = typeof raw.name === "string" && HEADER_NAME.test(raw.name) ? raw.name.toLowerCase() : fail("header_name", step);
			const op = raw.op ?? "equals";
			if (op !== "equals" && op !== "contains" && op !== "exists") fail("assert_op", step);
			return { type: "header", name, op: op as "equals", value };
		}
		case "body": {
			const op = raw.op ?? "contains";
			if (op !== "contains" && op !== "not_contains") fail("assert_op", step);
			if (!value) fail("assert_value", step);
			return { type: "body", op: op as "contains", value };
		}
		default:
			return fail("assert_invalid", step);
	}
}

/** The template names a text uses ({{name}} and {{secret.NAME}}). */
export function templateNames(text: string): string[] {
	return Array.from(text.matchAll(TEMPLATE), (m) => m[1]);
}

function checkTemplates(text: string, step: number, known: Set<string>, secrets: ReadonlySet<string>, allowSecrets: boolean) {
	for (const name of templateNames(text)) {
		if (name.startsWith("secret.")) {
			if (!allowSecrets) fail("secret_in_url", step);
			if (!secrets.has(name.slice(7))) fail("secret_unknown", step);
		} else if (!known.has(name)) fail("variable_unknown", step);
	}
}

/**
 * A check's steps from a request body. `secretNames` are the secrets the
 * monitor will hold, so a reference to one it does not is refused. Throws
 * StepInputError (a code and the step's index) on anything else.
 */
export function parseSteps(input: unknown, secretNames: ReadonlySet<string>): SyntheticStep[] {
	if (!Array.isArray(input) || !input.length) fail("steps_empty");
	if ((input as unknown[]).length > STEP_LIMITS.steps) fail("steps_too_many");
	const known = new Set<string>();
	let total = 0;
	return (input as unknown[]).map((raw, i): SyntheticStep => {
		if (!isObject(raw)) return fail("step_invalid", i);
		const name = raw.name === undefined || raw.name === "" ? `Step ${i + 1}` : str(raw.name, STEP_LIMITS.stepName, "step_name", i);
		if (CONTROL.test(name)) fail("step_name", i);
		const method = (STEP_METHODS as readonly unknown[]).includes(raw.method ?? "GET") ? ((raw.method ?? "GET") as StepMethod) : fail("method", i);
		const url = str(raw.url, 2048, "url", i).trim();
		if (CONTROL.test(url)) fail("url", i);
		checkTemplates(url, i, known, secretNames, false);
		// The URL's shape (scheme, port, host) is checked here when it has no
		// template; with one, the runner checks it once the values are in.
		if (!templateNames(url).length) {
			try {
				const u = new URL(url);
				if (u.protocol !== "http:" && u.protocol !== "https:") fail("url", i);
			} catch {
				fail("url", i);
			}
		}
		const headersRaw = raw.headers ?? [];
		if (!Array.isArray(headersRaw) || headersRaw.length > STEP_LIMITS.headers) fail("headers", i);
		const headers = (headersRaw as unknown[]).map((h) => {
			if (!isObject(h)) return fail("headers", i);
			const hn = typeof h.name === "string" && HEADER_NAME.test(h.name) ? h.name : fail("header_name", i);
			if (FORBIDDEN_HEADERS.has(hn.toLowerCase())) fail("header_forbidden", i);
			const hv = str(h.value, STEP_LIMITS.headerValue, "header_value", i, true);
			if (CONTROL.test(hv)) fail("header_value", i);
			checkTemplates(hv, i, known, secretNames, true);
			return { name: hn, value: hv };
		});
		const body = raw.body === undefined || raw.body === null || raw.body === "" ? null : str(raw.body, STEP_LIMITS.body, "body", i, true);
		if (body !== null) {
			if (method === "GET" || method === "HEAD") fail("body_method", i);
			checkTemplates(body, i, known, secretNames, true);
		}
		const timeoutSeconds = raw.timeoutSeconds ?? 10;
		if (typeof timeoutSeconds !== "number" || !Number.isInteger(timeoutSeconds) || timeoutSeconds < STEP_LIMITS.minTimeoutSeconds || timeoutSeconds > STEP_LIMITS.maxTimeoutSeconds) fail("timeout", i);
		total += timeoutSeconds as number;
		if (total > STEP_LIMITS.maxTotalSeconds) fail("total_timeout", i);
		const followRedirects = raw.followRedirects === undefined ? true : typeof raw.followRedirects === "boolean" ? raw.followRedirects : fail("step_invalid", i);
		const extractRaw = raw.extract ?? [];
		if (!Array.isArray(extractRaw) || extractRaw.length > STEP_LIMITS.extractions) fail("extract_invalid", i);
		const assertRaw = raw.assert ?? [];
		if (!Array.isArray(assertRaw) || assertRaw.length > STEP_LIMITS.assertions) fail("assert_invalid", i);
		const assert = (assertRaw as unknown[]).map((a) => parseAssertion(a, i));
		// Variables a step extracts are usable from the next step on.
		const extract = (extractRaw as unknown[]).map((e) => parseExtraction(e, i, known));
		return { name: name.trim(), method, url, headers, body, timeoutSeconds: timeoutSeconds as number, followRedirects: followRedirects as boolean, extract, assert };
	});
}

/** A monitor's secrets from a request body: name to value, null to remove. */
export function parseSecretsPatch(input: unknown): Record<string, string | null> {
	if (input === undefined || input === null) return {};
	if (!isObject(input)) return fail("secrets");
	const out: Record<string, string | null> = {};
	for (const [name, value] of Object.entries(input)) {
		if (!SECRET_NAME.test(name)) fail("secret_name");
		if (value === null) out[name] = null;
		else if (typeof value === "string" && value.length >= 1 && value.length <= STEP_LIMITS.secretValue && !CONTROL.test(value)) out[name] = value;
		else fail("secret_value");
	}
	return out;
}

/** The secrets after a patch, refusing more than the limit. */
export function applySecretsPatch(current: Record<string, string>, patch: Record<string, string | null>): Record<string, string> {
	const next = { ...current };
	for (const [name, value] of Object.entries(patch)) {
		if (value === null) delete next[name];
		else next[name] = value;
	}
	if (Object.keys(next).length > STEP_LIMITS.secrets) fail("secrets_too_many");
	return next;
}

// ── Running the pure parts ─────────────────────────────────────────────────

/** A text with its templates filled in; throws StepInputError("variable") for one with no value. */
export function fillTemplate(text: string, variables: Readonly<Record<string, string>>, secrets: Readonly<Record<string, string>>, encode?: (v: string) => string): string {
	return text.replace(TEMPLATE, (_, name: string) => {
		const value = name.startsWith("secret.") ? secrets[name.slice(7)] : variables[name];
		if (value === undefined) throw new StepInputError("variable");
		return encode ? encode(value) : value;
	});
}

export type StepResponse = { status: number; headers: Record<string, string>; body: string; responseMs: number };

const parseBodyJson = (body: string): unknown => {
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
};

/** The values a step pulls out of its response; throws StepInputError("extraction") when one is missing. */
export function extractValues(extract: readonly Extraction[], res: StepResponse): Record<string, string> {
	const out: Record<string, string> = {};
	let json: unknown;
	let parsed = false;
	for (const e of extract) {
		let value: string | undefined;
		if (e.from === "json") {
			if (!parsed) {
				json = parseBodyJson(res.body);
				parsed = true;
			}
			const v = readJsonPath(json, parseJsonPath(e.path) || []);
			value = v === undefined || v === null ? undefined : jsonText(v);
		} else if (e.from === "header") {
			value = res.headers[e.header];
		} else {
			const matcher = RE2JS.compile(e.pattern).matcher(res.body.slice(0, STEP_LIMITS.regexInput));
			value = matcher.find() ? (matcher.group(e.group) ?? undefined) : undefined;
		}
		if (value === undefined) throw new StepInputError("extraction");
		out[e.name] = value.slice(0, STEP_LIMITS.variableValue);
	}
	return out;
}

/** The index of the first assertion that fails, or -1. With no status assertion a step expects 2xx. */
export function firstFailedAssertion(asserts: readonly Assertion[], res: StepResponse): number {
	if (!asserts.some((a) => a.type === "status") && !statusMatches("200-299", res.status)) return asserts.length;
	let json: unknown;
	let parsed = false;
	const doc = () => {
		if (!parsed) {
			json = parseBodyJson(res.body);
			parsed = true;
		}
		return json;
	};
	for (let i = 0; i < asserts.length; i++) {
		const a = asserts[i];
		let ok = false;
		switch (a.type) {
			case "status":
				ok = statusMatches(a.value, res.status);
				break;
			case "latency":
				ok = res.responseMs <= a.maxMs;
				break;
			case "json": {
				const v = readJsonPath(doc(), parseJsonPath(a.path) || []);
				if (a.op === "exists") ok = v !== undefined;
				else if (v === undefined) ok = a.op === "not_equals";
				else if (a.op === "equals") ok = jsonText(v) === a.value;
				else if (a.op === "not_equals") ok = jsonText(v) !== a.value;
				else ok = jsonText(v).includes(a.value);
				break;
			}
			case "header": {
				const v = res.headers[a.name];
				ok = a.op === "exists" ? v !== undefined : v !== undefined && (a.op === "equals" ? v === a.value : v.includes(a.value));
				break;
			}
			case "body":
				ok = a.op === "contains" ? res.body.includes(a.value) : !res.body.includes(a.value);
				break;
		}
		if (!ok) return i;
	}
	return -1;
}

/** Text with every secret value (and anything else given) replaced, for anything that might be shown or logged. */
export function redact(text: string, values: Iterable<string>): string {
	let out = text;
	for (const v of values) if (v && v.length >= 3) out = out.split(v).join("[redacted]");
	return out;
}
