import { contentTypeOf, decodePairs, encodeQuery, headerOf, parseMultipart, requestUri, type WireRequest } from "./wire";

// SHIELD: virtual patching — does a request still match the patch? Before a
// neutralized sample is planned, it is checked here against the very rules it
// must trigger, so a sample the neutralizer broke is skipped instead of being
// reported later as a broken patch.
//
//   Edge packs   the SecLang subset rule packs use: SecRule over REQUEST_URI,
//                REQUEST_FILENAME, REQUEST_BASENAME, REQUEST_LINE, QUERY_STRING,
//                REQUEST_METHOD, REQUEST_HEADERS[:name], REQUEST_HEADERS_NAMES,
//                REQUEST_COOKIES[:name], REQUEST_COOKIES_NAMES, ARGS[:name],
//                ARGS_GET, ARGS_POST, ARGS_NAMES, ARGS_GET_NAMES, ARGS_POST_NAMES,
//                REQUEST_BODY, FILES, FILES_NAMES; operators @rx and @pm;
//                transformations none, urlDecodeUni, urlDecode, lowercase.
//   SDK rules    the virtual-patch rule shape (sdk/rasp/README.md): targets
//                method, path, query, header:<name>, cookie, body, request; ops
//                present, equals, contains_any, regex.
//
// Anything else is "unsupported", never a guess: the sample is then skipped.
// Edge's own pack tests (cli/internal/edge/packtest.go) run the neutralized
// bundled samples in real Coraza too (test-support/neutralized-pack-hits.json).
//
// Pure and browser-safe.

export type MatchResult = boolean | "unsupported";

// ------------------------------------------------------------------ SecLang

type SecRule = { id: number | null; variables: { name: string; selector: string | null }[]; op: "rx" | "pm"; arg: string; transforms: string[] };

const SECRULE = /^SecRule\s+(\S+)\s+"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"\s*$/;
const KNOWN_VARIABLES = new Set([
	"REQUEST_URI",
	"REQUEST_URI_RAW",
	"REQUEST_FILENAME",
	"REQUEST_BASENAME",
	"REQUEST_LINE",
	"QUERY_STRING",
	"REQUEST_METHOD",
	"REQUEST_HEADERS",
	"REQUEST_HEADERS_NAMES",
	"REQUEST_COOKIES",
	"REQUEST_COOKIES_NAMES",
	"ARGS",
	"ARGS_GET",
	"ARGS_POST",
	"ARGS_NAMES",
	"ARGS_GET_NAMES",
	"ARGS_POST_NAMES",
	"REQUEST_BODY",
	"FILES",
	"FILES_NAMES",
]);
const KNOWN_TRANSFORMS = new Set(["none", "urlDecodeUni", "urlDecode", "lowercase"]);

/** One SecRule directive, or null when it is outside the subset. */
export function parseSecRule(rule: string): SecRule | null {
	const m = SECRULE.exec(rule.trim());
	if (!m) return null;
	const variables: SecRule["variables"] = [];
	for (const v of m[1].split("|")) {
		const [name, ...rest] = v.split(":");
		const selector = rest.length ? rest.join(":") : null;
		if (!KNOWN_VARIABLES.has(name) || (selector !== null && !/^[A-Za-z0-9_.-]+$/.test(selector))) return null;
		variables.push({ name, selector });
	}
	const opText = m[2].replace(/\\"/g, '"');
	let op: SecRule["op"];
	let arg: string;
	if (opText.startsWith("@rx ")) [op, arg] = ["rx", opText.slice(4)];
	else if (opText.startsWith("@pm ")) [op, arg] = ["pm", opText.slice(4)];
	else if (!opText.startsWith("@") && !opText.startsWith("!")) [op, arg] = ["rx", opText];
	else return null;
	const actions = m[3];
	const id = /(?:^|,)\s*id:(\d+)/.exec(actions);
	let transforms: string[] = [];
	for (const t of Array.from(actions.matchAll(/(?:^|,)\s*t:([A-Za-z0-9]+)/g)).map((x) => x[1])) {
		if (!KNOWN_TRANSFORMS.has(t)) return null;
		transforms = t === "none" ? [] : [...transforms, t];
	}
	return { id: id ? Number(id[1]) : null, variables, op, arg, transforms };
}

/** A Go RE2 pattern as a JS RegExp: a leading (?i) becomes the i flag; any other inline flag is outside the subset. */
export function toRegExp(pattern: string, ignoreCase = false): RegExp | null {
	let source = pattern;
	let flags = ignoreCase ? "i" : "";
	if (source.startsWith("(?i)")) {
		source = source.slice(4);
		flags = "i";
	}
	if (/\(\?[a-zA-Z]/.test(source) || /\\[zAQE]|\(\?P?</.test(source)) return null;
	try {
		return new RegExp(source, flags);
	} catch {
		return null;
	}
}

function urlDecodeUni(v: string): string {
	const s = v.replace(/\+/g, " ").replace(/%u([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
	return s.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
		try {
			return decodeURIComponent(seq);
		} catch {
			return seq.replace(/%([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
		}
	});
}

function transform(v: string, ts: string[]): string {
	return ts.reduce((acc, t) => (t === "lowercase" ? acc.toLowerCase() : urlDecodeUni(acc)), v);
}

type Collections = {
	uri: string;
	filename: string;
	line: string;
	queryString: string;
	method: string;
	headers: [string, string][];
	cookies: [string, string][];
	argsGet: [string, string][];
	argsPost: [string, string][];
	body: string;
	files: [string, string][];
};

/** What Coraza sees of a request, for the variables in the subset. */
function collect(r: WireRequest): Collections {
	const ct = contentTypeOf(r);
	const headers = Object.entries(r.headers).map(([k, v]) => [k.toLowerCase(), v] as [string, string]);
	const cookies = (headerOf(r, "cookie") ?? "")
		.split(";")
		.map((c) => c.trim())
		.filter(Boolean)
		.map((c) => {
			const i = c.indexOf("=");
			return (i < 0 ? [c, ""] : [c.slice(0, i), c.slice(i + 1)]) as [string, string];
		});
	let argsPost: [string, string][] = [];
	const files: [string, string][] = [];
	if (r.body && ct.includes("application/x-www-form-urlencoded")) argsPost = decodePairs(r.body);
	else if (r.body && ct.includes("multipart/form-data")) {
		const mp = parseMultipart(r.body, headerOf(r, "content-type") ?? "");
		for (const p of mp?.parts ?? []) {
			if (p.filename !== null) files.push([p.name, p.filename]);
			else argsPost.push([p.name, p.content]);
		}
	}
	return {
		uri: requestUri(r),
		filename: r.path,
		line: `${r.method} ${requestUri(r)} HTTP/1.1`,
		queryString: encodeQuery(r.query),
		method: r.method,
		headers,
		cookies,
		argsGet: Object.entries(r.query),
		argsPost,
		body: r.body,
		files,
	};
}

function valuesOf(c: Collections, name: string, selector: string | null): string[] {
	const pick = (pairs: [string, string][], names = false) => {
		const chosen = selector === null ? pairs : pairs.filter(([k]) => k.toLowerCase() === selector.toLowerCase());
		return chosen.map(([k, v]) => (names ? k : v));
	};
	switch (name) {
		case "REQUEST_URI":
		case "REQUEST_URI_RAW":
			return [c.uri];
		case "REQUEST_FILENAME":
			return [c.filename];
		case "REQUEST_BASENAME":
			return [c.filename.split("/").pop() ?? ""];
		case "REQUEST_LINE":
			return [c.line];
		case "QUERY_STRING":
			return [c.queryString];
		case "REQUEST_METHOD":
			return [c.method];
		case "REQUEST_HEADERS":
			return pick(c.headers);
		case "REQUEST_HEADERS_NAMES":
			return pick(c.headers, true);
		case "REQUEST_COOKIES":
			return pick(c.cookies);
		case "REQUEST_COOKIES_NAMES":
			return pick(c.cookies, true);
		case "ARGS":
			return pick([...c.argsGet, ...c.argsPost]);
		case "ARGS_GET":
			return pick(c.argsGet);
		case "ARGS_POST":
			return pick(c.argsPost);
		case "ARGS_NAMES":
			return pick([...c.argsGet, ...c.argsPost], true);
		case "ARGS_GET_NAMES":
			return pick(c.argsGet, true);
		case "ARGS_POST_NAMES":
			return pick(c.argsPost, true);
		case "REQUEST_BODY":
			return c.body ? [c.body] : [];
		case "FILES":
			return pick(c.files);
		case "FILES_NAMES":
			return pick(c.files, true);
		default:
			return [];
	}
}

/** Whether one SecRule matches a request. */
export function secRuleMatches(rule: string, r: WireRequest): MatchResult {
	const parsed = parseSecRule(rule);
	if (!parsed) return "unsupported";
	const c = collect(r);
	let test: (v: string) => boolean;
	if (parsed.op === "rx") {
		const re = toRegExp(parsed.arg);
		if (!re) return "unsupported";
		test = (v) => re.test(v);
	} else {
		const words = parsed.arg
			.split(/\s+/)
			.filter(Boolean)
			.map((w) => w.toLowerCase());
		test = (v) => {
			const low = v.toLowerCase();
			return words.some((w) => low.includes(w));
		};
	}
	return parsed.variables.some((v) => valuesOf(c, v.name, v.selector).some((value) => test(transform(value, parsed.transforms))));
}

/** The pack rule ids a request matches; "unsupported" when a rule of the pack cannot be judged here. */
export function packMatches(rules: string[], r: WireRequest): number[] | "unsupported" {
	const out: number[] = [];
	for (const rule of rules) {
		const m = secRuleMatches(rule, r);
		if (m === "unsupported") return "unsupported";
		const id = parseSecRule(rule)?.id;
		if (m && id !== null && id !== undefined) out.push(id);
	}
	return out;
}

// -------------------------------------------------------------- SDK rules

export type SdkCondition = { target?: unknown; op?: unknown; values?: unknown; value?: unknown; ignoreCase?: unknown };

/** What an SDK rule target reads of a request (sdk/rasp/README.md "Virtual patches"). */
export function sdkTargetValue(r: WireRequest, target: string): string | undefined {
	const query = encodeQuery(r.query);
	const cookie = headerOf(r, "cookie") ?? "";
	if (target === "method") return r.method;
	if (target === "path") return r.path;
	if (target === "query") return query;
	if (target === "cookie") return cookie;
	if (target === "body") return r.body;
	if (target === "request") return `${r.path}?${query}\n${cookie}\n${r.body}`;
	if (target.startsWith("header:")) return headerOf(r, target.slice(7));
	return undefined;
}

const KNOWN_TARGET = /^(?:method|path|query|cookie|body|request|header:[a-z0-9-]{1,64})$/;

export function sdkConditionMatches(c: SdkCondition, r: WireRequest): MatchResult {
	const target = typeof c.target === "string" ? c.target : "";
	if (!KNOWN_TARGET.test(target)) return "unsupported";
	const v = sdkTargetValue(r, target);
	const values = Array.isArray(c.values) ? c.values.filter((x): x is string => typeof x === "string") : [];
	switch (c.op) {
		case "present":
			return v !== undefined && v !== "";
		case "equals":
			return v !== undefined && values.some((x) => x.toLowerCase() === v.toLowerCase());
		case "contains_any": {
			if (v === undefined) return false;
			const ci = c.ignoreCase === true;
			return values.some((x) => (ci ? v.toLowerCase().includes(x.toLowerCase()) : v.includes(x)));
		}
		case "regex": {
			const re = typeof c.value === "string" ? toRegExp(c.value) : null;
			if (!re) return "unsupported";
			return v !== undefined && re.test(v.slice(0, 65536));
		}
		default:
			return "unsupported";
	}
}

/** Whether a request matches every condition of an SDK virtual-patch rule. */
export function sdkRuleMatches(match: unknown, r: WireRequest): MatchResult {
	if (!Array.isArray(match) || !match.length) return "unsupported";
	let all = true;
	for (const c of match) {
		const m = sdkConditionMatches((c ?? {}) as SdkCondition, r);
		if (m === "unsupported") return "unsupported";
		all = all && m;
	}
	return all;
}
