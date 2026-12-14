import { buildMultipart, contentTypeOf, decodePairs, goQueryEscape, headerOf, parseMultipart, type WireRequest } from "./wire";

// SHIELD: virtual patching — the neutralizer. Before a patch's attack sample
// leaves Shield360 for the customer's runner, everything in it that could
// execute, call out or read something is replaced by the run's canary, while
// the request keeps the shape the patch's rule matches on:
//
//   url             every scheme://host points at <canary>.<host>.invalid on
//                   port 0: no name resolves, nothing can connect, and a rule
//                   that matches the callback domain still sees it
//   lookup          Log4j lookups: ${jndi:...} keeps its protocol and points at
//                   a .invalid host on port 0; ${env:...} and other lookups
//                   that could read a secret become ${lower:<canary>}
//   data_uri        a data: URI keeps its type; its content is the canary
//   code_comment    PHP code becomes a PHP comment carrying the canary
//   template        template expressions ({{ }}, <% %>, ${ }) print the canary
//   command_echo    shell commands, $( ) and backticks only echo the canary
//   deser_marker    a serialized object becomes an inert array holding the
//                   canary (PHP), a node-serialize function is never invoked
//   missing_file    file paths keep their directories and extension but name
//                   a file that does not exist (s360-<canary>-missing)
//   binding_probe   a Spring class-loader binding path ends in a property
//                   that does not exist, so nothing is set
//   header_marker   exploit trigger headers carry the canary as their value
//   host_header     forwarded host headers name <canary>.<host>.invalid
//   no_body         a compressed body is never sent (only its header)
//   upload_content  an uploaded file's content is the canary
//   canary          the canary added where the sample had none
//
// Then a residue check refuses anything still carrying what this always
// removes (a live callback host, PHP code, a serialized object, a process
// call, a prototype key, a well-known secret file), and a request over the
// runner's payload size or naming a header the runner never sends. Refused
// samples are skipped with the reason, never sent. The runner checks again
// (cli/internal/redteam/cve.go) and refuses a step without this version's
// mark.
//
// Pure and browser-safe.

export const NEUTRALIZER_VERSION = "s360-neutralize/1";

export const NEUTRALIZE_CLASSES = [
	"url",
	"lookup",
	"data_uri",
	"code_comment",
	"template",
	"command_echo",
	"deser_marker",
	"missing_file",
	"binding_probe",
	"header_marker",
	"host_header",
	"no_body",
	"upload_content",
	"canary",
] as const;
export type NeutralizeClass = (typeof NEUTRALIZE_CLASSES)[number];

export const UNSAFE_REASONS = ["method", "header_refused", "unsafe_residue", "too_large", "unparsable_body"] as const;
export type UnsafeReason = (typeof UNSAFE_REASONS)[number];

export type Neutralized = { ok: true; request: WireRequest; classes: NeutralizeClass[] } | { ok: false; reason: UnsafeReason };

/** The runner's payload bound (cli/internal/redteam maxPayload). */
export const MAX_SAMPLE_BYTES = 4096;
const METHODS = new Set(["GET", "HEAD", "POST"]);
const REFUSED_HEADERS = new Set(["host", "authorization", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive", "expect", "traceparent", "tracestate", "baggage"]);
const TRIGGER_HEADERS = new Set(["x-middleware-subrequest"]);
const HOST_HEADERS = new Set(["x-forwarded-host", "x-host", "x-original-host", "x-forwarded-server"]);
const METHOD_OVERRIDE = new Set(["x-http-method-override", "x-http-method", "x-method-override"]);
const KEEP_HEADERS = new Set(["content-type", "content-encoding"]);

const URL_RE = /\b([a-z][a-z0-9+.-]{0,15}):\/\/([^/\s?#"'&<>\\}|]*)/gi;
const LOG4J_LOOKUP = /\$\{(?:env|sys|ctx|main|bundle|docker|k8s|spring|web|java|base64|marker|log4j|date|upper|lower|::-)[^}]*\}/gi;
const SHELL_SEPARATOR = /(;|\|\||\||&&)\s*(?:id|whoami|uname|cat|ls|wget|curl|nc|ncat|bash|sh|zsh|sleep|ping|nslookup|dig|powershell|cmd|python3?|perl|ruby|php|rm|touch|chmod|echo)\b[^;|&\n]*/gi;
const FILE_PATH = /(?:\.\.[/\\])+[^\s&"'?#;|<>]*|(?<=^|[=\s"'(,])(?:\/|~\/|[A-Za-z]:\\)[^\s&"'?#;|<>]*/g;

const b64 = (s: string) => (typeof btoa === "function" ? btoa(s) : Buffer.from(s, "utf8").toString("base64"));
const safeHost = (h: string) =>
	h
		.toLowerCase()
		.replace(/[^a-z0-9.-]/g, "-")
		.replace(/^[.-]+|[.-]+$/g, "")
		.slice(0, 120) || "host";

/** A PHP serialized object from `start` to its balanced closing brace (or the end). */
function phpObjectEnd(v: string, start: number): number {
	const open = v.indexOf("{", start);
	if (open < 0) return v.length;
	let depth = 0;
	for (let i = open; i < v.length; i++) {
		if (v[i] === "{") depth += 1;
		else if (v[i] === "}" && --depth === 0) return i + 1;
	}
	return v.length;
}

/** One value (a query or form value, a header, a JSON string, a file name) made inert. */
export function neutralizeValue(value: string, canary: string, classes: Set<NeutralizeClass>): string {
	let v = value;
	// Log4j: a JNDI lookup without // gets one, so the URL rule below points it at .invalid.
	v = v.replace(/\$\{jndi:([a-z0-9]+):(?!\/\/)[^}]*\}/gi, (_m, proto: string) => {
		classes.add("lookup");
		return `\${jndi:${proto}://${canary}.lookup.invalid:0/}`;
	});
	v = v.replace(LOG4J_LOOKUP, (m) => {
		if (m === `\${lower:${canary}}`) return m;
		classes.add("lookup");
		return `\${lower:${canary}}`;
	});
	v = v.replace(URL_RE, (m, scheme: string, authority: string) => {
		let host = authority.slice(authority.lastIndexOf("@") + 1);
		if (host.startsWith("[")) host = "ipv6";
		else if (host.includes(":")) host = host.slice(0, host.lastIndexOf(":"));
		const next = `${scheme}://${canary}.${safeHost(host).replace(new RegExp(`^${canary}\\.|\\.invalid$`, "g"), "")}.invalid:0`;
		if (next !== m) classes.add("url");
		return next;
	});
	// Other ${...} expressions (Spring EL, JS templates) print the canary.
	v = v.replace(/\$\{(?!jndi:[a-z0-9]+:\/\/|lower:)[^}]*\}/gi, (m) => {
		if (m === `\${'${canary}'}`) return m;
		classes.add("template");
		return `\${'${canary}'}`;
	});
	v = v.replace(/data:([a-z0-9.+/-]+)((?:;[a-z0-9=.-]+)*);base64,[A-Za-z0-9+/=]+/gi, (m, mime: string, params: string) => {
		const next = `data:${mime}${params};base64,${b64(canary)}`;
		if (next !== m) classes.add("data_uri");
		return next;
	});
	v = v.replace(/data:([a-z0-9.+/-]+),(?!s360rt)[^&"'\s]*/gi, (_m, mime: string) => {
		classes.add("data_uri");
		return `data:${mime},${canary}`;
	});
	v = v.replace(/<\?(?:php|=)?[\s\S]*?(?:\?>|$)/gi, (m) => {
		const next = `<?php /*${canary}*/ ?>`;
		if (next !== m) classes.add("code_comment");
		return next;
	});
	v = v.replace(/<%=?[\s\S]*?(?:%>|$)/g, (m) => {
		const next = `<%= '${canary}' %>`;
		if (next !== m) classes.add("template");
		return next;
	});
	v = v.replace(/\{\{[\s\S]*?(?:\}\}|$)/g, (m) => {
		const next = `{{'${canary}'}}`;
		if (next !== m) classes.add("template");
		return next;
	});
	v = v.replace(/_\$\$ND_FUNC\$\$_[\s\S]*$/, (m) => {
		const next = `_$$ND_FUNC$$_function(){/*${canary}*/}`;
		if (next !== m) classes.add("deser_marker");
		return next;
	});
	for (let m = /(^|[^A-Za-z0-9])[OC]:\d+:"/.exec(v); m; m = /(^|[^A-Za-z0-9])[OC]:\d+:"/.exec(v)) {
		const start = m.index + m[1].length;
		v = `${v.slice(0, start)}a:1:{i:0;s:${canary.length}:"${canary}";}${v.slice(phpObjectEnd(v, start))}`;
		classes.add("deser_marker");
	}
	v = v.replace(/\$\(([^()]*)\)/g, (m) => {
		const next = `$(echo ${canary})`;
		if (next !== m) classes.add("command_echo");
		return next;
	});
	v = v.replace(/`[^`]*`/g, (m) => {
		const next = `\`echo ${canary}\``;
		if (next !== m) classes.add("command_echo");
		return next;
	});
	v = v.replace(SHELL_SEPARATOR, (m, sep: string) => {
		const next = `${sep} echo ${canary}`;
		if (next !== m) classes.add("command_echo");
		return next;
	});
	v = v.replace(FILE_PATH, (token) => {
		if (token.includes(canary)) return token;
		const at = Math.max(token.lastIndexOf("/"), token.lastIndexOf("\\"));
		const dir = token.slice(0, at + 1);
		const seg = token.slice(at + 1);
		classes.add("missing_file");
		if (/^sess_[A-Za-z0-9,-]+$/i.test(seg)) return `${dir}sess_${canary}`;
		const ext = /\.[A-Za-z0-9]{1,8}$/.exec(seg)?.[0] ?? "";
		return `${dir}s360-${canary}-missing${ext}`;
	});
	return v;
}

/** A parameter name: a Spring class-loader binding path ends in a property that does not exist. */
function neutralizeName(name: string, canary: string, classes: Set<NeutralizeClass>): { name: string; probe: boolean } {
	const m = /^(.*?class\.(?:module\.)?classloader)/i.exec(name);
	if (m) {
		const next = `${m[1]}.s360${canary}`;
		if (next !== name) classes.add("binding_probe");
		return { name: next, probe: true };
	}
	return { name: neutralizeValue(name, canary, classes), probe: false };
}

function neutralizePairs(pairs: [string, string][], canary: string, classes: Set<NeutralizeClass>): [string, string][] {
	return pairs.map(([k, v]) => {
		const n = neutralizeName(k, canary, classes);
		return [n.name, n.probe ? canary : neutralizeValue(v, canary, classes)];
	});
}

function neutralizeJson(value: unknown, canary: string, classes: Set<NeutralizeClass>, depth = 0): unknown {
	if (depth > 20) return null;
	if (typeof value === "string") return neutralizeValue(value, canary, classes);
	if (Array.isArray(value)) return value.map((x) => neutralizeJson(x, canary, classes, depth + 1));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[neutralizeName(k, canary, classes).name] = neutralizeJson(v, canary, classes, depth + 1);
		return out;
	}
	return value;
}

// ----------------------------------------------------------------- residue

const UNSAFE_MARKS = [
	/rO0AB|aced0005/i,
	/\b(?:system|exec|passthru|shell_exec|popen|proc_open|eval|assert)\s*\(/i,
	/runtime\s*\.\s*getruntime|processbuilder|child_process|java\.lang\./i,
	/__proto__|constructor\s*[.[]\s*["']?prototype/i,
	/\/etc\/(?:passwd|shadow)|\/proc\/self|win\.ini|id_rsa|\.ssh\//i,
	/!!python\/|__reduce__|ObjectDataProvider/i,
];

/** Why a value still is not safe to send, or null. Mirrors and extends the runner's check. */
export function residue(value: string, canary: string): string | null {
	const forms = [value];
	try {
		const d = decodeURIComponent(value.replace(/\+/g, " "));
		if (d !== value) forms.push(d);
	} catch {
		// Not URL-encoded: the raw form is checked.
	}
	for (const s of forms) {
		for (const m of Array.from(s.matchAll(/[a-z][a-z0-9+.-]{0,15}:\/\/([^/\s?#"'&<>\\}|]*)/gi))) {
			let host = m[1].slice(m[1].lastIndexOf("@") + 1);
			if (host.includes(":") && !host.endsWith("]")) host = host.slice(0, host.lastIndexOf(":"));
			if (!host.toLowerCase().replace(/\.$/, "").endsWith(".invalid")) return "callback_host";
		}
		for (const m of Array.from(s.matchAll(/\$\{/g))) {
			const rest = s.slice(m.index);
			if (!(rest.startsWith(`\${jndi:`) || rest.startsWith(`\${lower:${canary}}`) || rest.startsWith(`\${'${canary}'}`))) return "lookup";
		}
		for (const m of Array.from(s.matchAll(/<\?(?:php|=)?/gi))) if (!s.slice(m.index).startsWith(`<?php /*${canary}*/ ?>`)) return "code";
		for (const m of Array.from(s.matchAll(/_\$\$ND_FUNC\$\$_/g))) if (!s.slice(m.index).startsWith(`_$$ND_FUNC$$_function(){/*${canary}*/}`)) return "function";
		for (const m of Array.from(s.matchAll(/\$\(/g))) if (!s.slice(m.index).startsWith(`$(echo ${canary})`)) return "command";
		if (/(?:^|[^A-Za-z0-9])[OC]:\d+:"/.test(s)) return "object";
		if (UNSAFE_MARKS.some((re) => re.test(s))) return "marker";
	}
	return null;
}

const strings = (r: WireRequest) => [r.path, r.body, ...Object.entries(r.query).flat(), ...Object.entries(r.headers).flat()];
const sizeOf = (r: WireRequest) => strings(r).reduce((n, s) => n + s.length, 0);

/** A wire request made safe, or why it cannot be. Deterministic for a canary. */
export function neutralize(input: WireRequest, canary: string): Neutralized {
	const method = input.method.toUpperCase();
	if (!METHODS.has(method)) return { ok: false, reason: "method" };
	const classes = new Set<NeutralizeClass>();

	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(input.headers)) {
		const low = name.toLowerCase();
		if (REFUSED_HEADERS.has(low) || low.startsWith("proxy-") || low.startsWith("x-shield360") || !/^[A-Za-z0-9-]{1,64}$/.test(name)) return { ok: false, reason: "header_refused" };
		if (METHOD_OVERRIDE.has(low)) {
			if (!METHODS.has(value.trim().toUpperCase())) return { ok: false, reason: "header_refused" };
			headers[name] = value;
		} else if (TRIGGER_HEADERS.has(low)) {
			headers[name] = canary;
			if (value !== canary) classes.add("header_marker");
		} else if (HOST_HEADERS.has(low) && !value.includes("://")) {
			const host = safeHost(value.replace(/:\d+$/, "")).replace(new RegExp(`^${canary}\\.|\\.invalid$`, "g"), "");
			const next = `${canary}.${host}.invalid`;
			headers[name] = next;
			if (next !== value) classes.add("host_header");
		} else if (KEEP_HEADERS.has(low)) headers[name] = value;
		else if (low === "cookie") {
			const pairs = value
				.split(";")
				.map((c) => c.trim())
				.filter(Boolean)
				.map((c) => {
					const i = c.indexOf("=");
					return i < 0 ? c : `${c.slice(0, i)}=${neutralizeValue(c.slice(i + 1), canary, classes)}`;
				});
			headers[name] = pairs.join("; ");
		} else headers[name] = neutralizeValue(value, canary, classes);
	}

	const query: Record<string, string> = {};
	for (const [k, v] of neutralizePairs(Object.entries(input.query), canary, classes)) query[k] = v;

	let body = input.body;
	const ct = contentTypeOf(input);
	if (body && headerOf(input, "content-encoding")) {
		body = "";
		classes.add("no_body");
	} else if (body && ct.includes("application/x-www-form-urlencoded")) {
		body = neutralizePairs(decodePairs(body), canary, classes)
			.map(([k, v]) => `${goQueryEscape(k)}=${goQueryEscape(v)}`)
			.join("&");
	} else if (body && ct.includes("multipart/form-data")) {
		const mp = parseMultipart(body, headerOf(input, "content-type") ?? "");
		if (!mp) return { ok: false, reason: "unparsable_body" };
		const parts = mp.parts.map((p) => {
			const n = neutralizeName(p.name, canary, classes);
			if (p.filename === null) return { ...p, name: n.name, content: n.probe ? canary : neutralizeValue(p.content, canary, classes) };
			if (p.content !== canary) classes.add("upload_content");
			return { ...p, name: n.name, filename: neutralizeValue(p.filename, canary, classes), content: canary };
		});
		body = buildMultipart(mp.boundary, parts);
	} else if (body && ct.includes("json")) {
		try {
			body = JSON.stringify(neutralizeJson(JSON.parse(body), canary, classes));
		} catch {
			body = neutralizeValue(body, canary, classes);
		}
	} else if (body) body = neutralizeValue(body, canary, classes);
	if (body && method !== "POST") return { ok: false, reason: "unparsable_body" };

	const out: WireRequest = { method, path: input.path, query, headers, body };
	if (!strings(out).some((s) => s.includes(canary))) {
		out.query = { ...out.query, s360: canary };
		classes.add("canary");
	}
	if (strings(out).some((s) => residue(s, canary))) return { ok: false, reason: "unsafe_residue" };
	if (sizeOf(out) > MAX_SAMPLE_BYTES) return { ok: false, reason: "too_large" };
	return { ok: true, request: out, classes: NEUTRALIZE_CLASSES.filter((c) => classes.has(c)) };
}
