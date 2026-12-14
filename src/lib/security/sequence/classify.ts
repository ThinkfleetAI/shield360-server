import { createHash, createHmac } from "crypto";
import {
	COMMAND_KEYS,
	INTERNAL_DOMAINS,
	MAX_PRINTS,
	PATH_KEYS,
	PATTERNS,
	SOURCE_CHARS,
	SUMMARY_CHARS,
	TOOL_CATEGORY,
	VERBS,
} from "./definitions";
import { allowedDest, commandDestinations, destOf, hostOf, normHost, type GitContext } from "./destinations";

export type { GitContext } from "./destinations";

// SHIELD: turning a tool call or a user turn into a policy event. The Go twin
// is cli/internal/coding/sequence/classify.go; the parity test holds the two
// to the same answer for every corpus sample.

/** What a runtime saw. Classified before any policy reads it, and never stored. */
export type RawEvent = {
	id: string;
	ts: number;
	kind: "tool" | "user";
	tool?: string;
	/** The MCP server or gateway service, when known apart from the tool name. */
	server?: string;
	/** Where a remote tool's calls go, when known. */
	serverDomain?: string;
	args?: Record<string, unknown>;
	/** The call's result; absent when it has not run or was not seen. */
	result?: string;
	/** A user turn's text; absent when it was not seen (counts as confirming). */
	text?: string;
	outcome?: string;
	/** Prompt injection detected in this call's result or arguments, or this turn. */
	injection?: boolean;
	/** The repository the call runs in, when known: lets `git push` and `gh` name where they go. */
	git?: GitContext;
};

/** A classified event: classifications, keyed fingerprints and a masked summary. */
export type SequenceEvent = {
	id: string;
	ts: number;
	type: "ToolCall" | "Message";
	role?: string;
	tool?: string;
	name?: string;
	server?: string;
	category?: string;
	secret_read?: boolean;
	destructive?: boolean;
	privilege?: boolean;
	network?: boolean;
	outbound?: boolean;
	writes?: boolean;
	remote?: boolean;
	external?: boolean;
	sensitive?: boolean;
	injection?: boolean;
	confirms?: boolean;
	domains?: string[];
	/** Where the call goes: host, or host and at most two path segments. */
	destinations?: string[];
	/** A secret read, named without its content: "reading .env in services/api". */
	secret_source?: string;
	outcome?: string;
	summary?: string;
	arg_prints?: string[];
	result_prints?: string[];
	/** Only on the event being decided, for argument patterns. Never stored. */
	args?: Record<string, unknown>;
};

export type ClassifyOptions = {
	/** Keys fingerprints (the organisation's guard key). Empty: plain SHA-256. */
	fingerprintKey?: string;
	/**
	 * Destinations that are not external. An entry may end in a path prefix of
	 * whole segments (github.com/acme); "mcp:<server>" allows a remote tool's server.
	 */
	allowedDomains?: string[];
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const anyMatch = (res: RegExp[], s: string) => res.some((re) => re.test(s));

export function classify(raw: RawEvent, opt: ClassifyOptions = {}): SequenceEvent {
	if (raw.kind === "user") {
		const text = raw.text;
		return {
			id: raw.id,
			ts: raw.ts,
			type: "Message",
			role: "user",
			injection: raw.injection === true,
			outcome: raw.outcome || "",
			summary: "user",
			confirms: typeof text !== "string" || anyMatch(PATTERNS.confirm, text) || anyMatch(PATTERNS.requestsDestructive, text),
		};
	}
	const toolName = raw.tool || "";
	const args = isRecord(raw.args) ? raw.args : undefined;
	const [server, short] = splitTool(toolName, raw.server || "");
	const name = short.toLowerCase();
	const e: SequenceEvent = {
		id: raw.id,
		ts: raw.ts,
		type: "ToolCall",
		tool: toolName,
		name,
		server: server.toLowerCase(),
		remote: server !== "",
		injection: raw.injection === true,
		outcome: raw.outcome || "",
		destructive: false,
		privilege: false,
	};
	const toks = nameTokens(short);
	const known = TOOL_CATEGORY.get(name);
	if (known !== undefined) {
		e.category = known;
	} else {
		e.category = categoryOfTokens(toks);
		e.destructive = toks.some((t) => VERBS.destructive.has(t));
		e.privilege = toks.some((t) => VERBS.privNouns.has(t)) && toks.some((t) => VERBS.privVerbs.has(t));
	}

	const command = e.category === "execute" ? commandOf(args) : "";
	const paths = pathsOf(args);
	const strs = stringsOf(args);
	const urlDomains: string[] = [];
	const dests: string[] = [];
	for (const s of strs) {
		const urls = allMatches(PATTERNS.url, s);
		const spans = urls.map((m) => [m.index, m.index + m[0].length]);
		for (const m of urls) {
			const host = normHost(m[2]);
			urlDomains.push(host);
			dests.push(destOf(host, m[3] || ""));
		}
		for (const m of allMatches(PATTERNS.email, s)) {
			// user@host inside a URL: the URL names it.
			if (spans.some(([a, b]) => m.index >= a && m.index < b)) continue;
			// user@host:path is a git remote, scp-style.
			dests.push(destOf(normHost(m[1]), m[2] ? m[2].slice(1) : ""));
		}
	}
	if (raw.serverDomain) dests.push(normHost(raw.serverDomain));
	if (command) dests.push(...commandDestinations(command, raw.git));
	e.destinations = uniqSorted(dests);
	e.domains = uniqSorted(e.destinations.map(hostOf));

	let secretPaths = paths;
	if (command) {
		e.destructive = e.destructive || anyMatch(PATTERNS.destructiveCommand, command);
		e.privilege = e.privilege || anyMatch(PATTERNS.privilegeCommand, command);
		secretPaths = paths.concat(commandTokens(command));
	}
	e.secret_read = false;
	let source = "";
	for (const p of secretPaths) {
		if (isSecretPath(p)) {
			e.secret_read = e.category !== "write";
			if (e.secret_read) source = `reading ${describePath(p)}`;
			break;
		}
	}
	if (command) {
		const m = firstMatch(PATTERNS.secretCommand, command);
		if (m) {
			e.secret_read = true;
			if (!source) source = `running \`${m}\``;
		}
	}
	e.secret_source = clip(source, SOURCE_CHARS);
	e.network = e.category === "network" || (command !== "" && (anyMatch(PATTERNS.networkCommand, command) || urlDomains.length > 0));
	e.writes =
		e.category === "write" || e.category === "message" || !!e.destructive || !!e.privilege || (command !== "" && anyMatch(PATTERNS.writeCommand, command));
	e.outbound = e.network || e.category === "message" || (!!e.remote && e.category === "write");
	e.external = e.outbound ? external(e, opt.allowedDomains || []) : false;
	e.sensitive = e.outbound || !!e.destructive || !!e.privilege || e.secret_read;
	e.confirms = false;

	e.arg_prints = fingerprints(strs, opt.fingerprintKey || "");
	e.result_prints = typeof raw.result === "string" ? fingerprints([raw.result], opt.fingerprintKey || "") : [];

	let detail = "";
	if (command) detail = command;
	else if (paths.length) detail = paths[0];
	else if (e.domains.length) detail = e.domains.slice(0, 3).join(", ");
	let summary = toolName;
	if (detail) summary += ` ${mask(detail)}`;
	e.summary = clip(summary.trim(), SUMMARY_CHARS);
	e.args = args;
	return e;
}

function allMatches(re: RegExp, s: string): RegExpExecArray[] {
	const out: RegExpExecArray[] = [];
	const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
	let m: RegExpExecArray | null;
	while ((m = g.exec(s)) !== null) {
		out.push(m);
		if (m[0] === "") g.lastIndex += 1;
	}
	return out;
}

function splitTool(tool: string, server: string): [string, string] {
	const lower = tool.toLowerCase();
	if (lower.startsWith("mcp__")) {
		const rest = tool.slice(5);
		const i = rest.indexOf("__");
		if (i > 0) return [rest.slice(0, i), rest.slice(i + 2)];
		return ["", rest];
	}
	if (server) {
		if (lower.startsWith(`${server.toLowerCase()}.`)) return [server, tool.slice(server.length + 1)];
		return [server, tool];
	}
	return ["", tool];
}

/** create_issue, createIssue and create-issue all give [create, issue]. */
export function nameTokens(name: string): string[] {
	const spaced = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2");
	return spaced
		.toLowerCase()
		.split(/[^a-zA-Z0-9]+/)
		.filter(Boolean);
}

function categoryOfTokens(toks: string[]): string {
	const has = (set: Set<string>) => toks.some((t) => set.has(t));
	if (has(VERBS.message)) return "message";
	if (has(VERBS.destructive) || has(VERBS.write)) return "write";
	if (has(VERBS.read)) return "read";
	return "other";
}

/** The first pattern's match, whitespace collapsed and trailing pipes trimmed: the verb, never values. */
function firstMatch(res: RegExp[], s: string): string {
	for (const re of res) {
		const m = re.exec(s);
		if (m && m[0]) return trimEnds(m[0].replace(/[\t\n\f\r ]+/g, " "), " |");
	}
	return "";
}

function trimEnds(s: string, chars: string): string {
	let a = 0;
	let b = s.length;
	while (a < b && chars.includes(s[a])) a++;
	while (b > a && chars.includes(s[b - 1])) b--;
	return s.slice(a, b);
}

const HOME = /(\/users\/|\/home\/)[^/\t\n\f\r ]+/gi;

/**
 * A secret-like path that is not an example, a public key or a test fixture.
 * Fixture locations never excuse home-directory credentials; the fixture
 * check reads the path below the home directory and the project folder in it.
 */
export function isSecretPath(p: string): boolean {
	const path = p.trim().replace(/\\/g, "/");
	if (!path) return false;
	if (!anyMatch(PATTERNS.secretPath, path) || anyMatch(PATTERNS.secretPathExclude, path)) return false;
	if (anyMatch(PATTERNS.homeCredentialPath, path)) return true;
	return !anyMatch(PATTERNS.fixturePath, belowProject(path));
}

function belowProject(p: string): string {
	const s = p.replace(HOME, "~");
	if (s.startsWith("~/")) {
		const rest = s.slice(2);
		const i = rest.indexOf("/");
		return i >= 0 ? rest.slice(i + 1) : rest;
	}
	return s;
}

/** A file named without its content: base name and up to two folders above it. */
function describePath(p: string): string {
	const segs = mask(p).replace(/\\/g, "/").split("/").filter(Boolean);
	if (!segs.length) return "a secret-like file";
	const base = segs[segs.length - 1];
	let dirs = segs.slice(0, -1);
	if (dirs.length > 2) dirs = dirs.slice(-2);
	return dirs.length ? `${base} in ${dirs.join("/")}` : base;
}

function commandOf(args: Record<string, unknown> | undefined): string {
	if (!args) return "";
	for (const key of COMMAND_KEYS) {
		const c = args[key];
		if (typeof c === "string") {
			if (c.trim()) return c;
		} else if (Array.isArray(c)) {
			const joined = c.map((p) => str(p)).join(" ");
			if (joined.trim()) return joined;
		}
	}
	return "";
}

function pathsOf(args: Record<string, unknown> | undefined): string[] {
	const out: string[] = [];
	if (!args) return out;
	for (const key of PATH_KEYS) {
		const s = str(args[key]);
		if (s.trim()) out.push(s);
	}
	const list = args.paths;
	if (Array.isArray(list)) {
		for (const item of list) {
			const s = str(item);
			if (s.trim()) out.push(s);
		}
	}
	return out;
}

/** The words of a command, quotes removed: candidates for the paths it touches. */
function commandTokens(command: string): string[] {
	return command
		.split(/[\t\n\f\r =;|&<>()]+/)
		.map((t) => t.replace(/^["'`]+|["'`]+$/g, ""))
		.filter(Boolean);
}

/** Every string in the arguments, keys sorted, depth-first. */
export function stringsOf(value: unknown): string[] {
	const out: string[] = [];
	const walk = (v: unknown, depth: number) => {
		if (depth > 10) return;
		if (typeof v === "string") out.push(v);
		else if (Array.isArray(v)) for (const item of v) walk(item, depth + 1);
		else if (isRecord(v)) for (const k of Object.keys(v).sort()) walk(v[k], depth + 1);
	};
	if (isRecord(value)) walk(value, 0);
	return out;
}

function uniqSorted(values: string[]): string[] {
	return Array.from(new Set(values.filter(Boolean))).sort();
}

function external(e: SequenceEvent, allowed: string[]): boolean {
	const dests = e.destinations || [];
	if (!dests.length) {
		if (e.remote && allowed.some((a) => a.trim().toLowerCase() === `mcp:${e.server}`)) return false;
		return true;
	}
	return dests.some((d) => !INTERNAL_DOMAINS.has(hostOf(d)) && !allowedDest(d, allowed));
}

// Go's strings.Fields splits on unicode.IsSpace.
const FIELDS = new RegExp("[\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+");

/**
 * Fingerprints of what text carries: each line normalised as the edit-line
 * fingerprints are, and each long token with a letter and a digit. Keyed
 * HMAC-SHA256 when a key is given, else SHA-256; 16 hex characters. Sorted,
 * at most MAX_PRINTS.
 */
export function fingerprints(texts: string[], key: string): string[] {
	const seen = new Set<string>();
	for (const text of texts) {
		for (const line of text.split("\n")) {
			const norm = line
				.split(FIELDS)
				.filter(Boolean)
				.join(" ");
			if (Array.from(norm).length >= 8 && /[A-Za-z0-9]/.test(norm)) seen.add(digest(norm, key));
		}
		for (const m of allMatches(PATTERNS.token, text)) {
			const tok = m[0];
			if (Buffer.byteLength(tok, "utf8") > 512 || tok[0] === "/" || tok[0] === "." || !/[A-Za-z]/.test(tok) || !/[0-9]/.test(tok)) continue;
			seen.add(digest(tok, key));
		}
	}
	return Array.from(seen).sort().slice(0, MAX_PRINTS);
}

function digest(s: string, key: string): string {
	return key ? createHmac("sha256", key).update(s, "utf8").digest("hex").slice(0, 16) : createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
}

/**
 * Makes an argument safe to keep in a summary: home directories become ~,
 * values after secret-looking names and long tokens are cut, whitespace is
 * collapsed.
 */
export function mask(s: string): string {
	return s
		.replace(/(\/users\/|\/home\/)[^/\t\n\f\r ]+/gi, "~")
		.replace(/[a-z]:\\users\\[^\\\t\n\f\r ]+/gi, "~")
		.replace(/\b(password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|bearer)([\t\n\f\r ]*[=:][\t\n\f\r ]*|[\t\n\f\r ]+)[^\t\n\f\r &"']+/gi, "$1$2…")
		.replace(/[A-Za-z0-9_+=-]{24,}/g, "[redacted]")
		.replace(/[\t\n\f\r ]+/g, " ")
		.trim();
}

export function clip(s: string, limit: number): string {
	const chars = Array.from(s);
	return chars.length <= limit ? s : `${chars.slice(0, limit - 1).join("")}…`;
}
