import { normalisePackage } from "@/lib/security/rasp/advisories";
import { parseSinkRule } from "@/lib/security/rasp/sinks";
import { RASP_SINK_CHECKS } from "@/lib/security/rasp/types";
import curatedJson from "./guard-functions.json";

// SHIELD: virtual patching — CVE function guards, the generator. Pure,
// deterministic and browser-safe (no model, no network).
//
// A CVE function guard is a sink rule (sdk/rasp/README.md "Sink rules") that
// carries the advisory's CVE ids: it guards the vulnerable function of a
// third-party package, so the protection holds whatever the payload looks
// like. One advisory gives zero or more guards, from, in order:
//
//   1. the curated map (guard-functions.json): reviewed entries naming the
//      vulnerable function of a package for listed advisory ids, with the
//      exact argument and check;
//   2. OSV fields that name functions (affected[].ecosystem_specific
//      affected_functions / imports[].symbols, database_specific
//      affected_functions; kept per package by osv-normalize.ts), checked by
//      the advisory's CWE ids (checkForCwe). A function the curated map also
//      names is taken from the map.
//
// Never a guess: an advisory with no named function gets no guard. Only npm
// and PyPI, the ecosystems whose SDKs (Node, Python) apply sink rules. Every
// guard is monitor-only (`action: "monitor"`), applies to the advisory's
// affected versions (`versions`, half-open, omitted when a range has no
// upper bound) and is checked by parseGuardRule, the same check the delivery
// path runs again on stored guards.

/** The checks a guard may run: every sink rule check, and three for guards only. */
export const GUARD_CHECKS = [...RASP_SINK_CHECKS, "proto", "budget", "input"] as const;
export type GuardCheck = (typeof GUARD_CHECKS)[number];

/** Guards per app the signed config carries (apart from the 64 sink rules). */
export const MAX_GUARDS = 256;
/** Guards one advisory may give. */
export const MAX_GUARDS_PER_ADVISORY = 20;
/** The sink rule id limit: the event sink `rule:<id>` fits 64. */
export const GUARD_ID_MAX = 59;
/** A guard id as the SDKs accept it (sdk/rasp/README.md "CVE function guards"): lower-case dotted words; the ids made here are `guard.<advisory>.<function>`. */
export const GUARD_ID = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
export const isGuardId = (id: unknown): id is string => typeof id === "string" && id.length <= GUARD_ID_MAX && GUARD_ID.test(id);
/** A guard's advisory ids: CVE or GitHub advisory ids only, 1 to 16. */
export const GUARD_CVE = /^CVE-\d{4}-\d{4,7}$/;
export const GUARD_GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;
const MAX_GUARD_CVES = 16;

/** Default `maxLength` of a budget guard when no curated entry sets one. */
export const DEFAULT_BUDGET_LENGTH = 10_000;
const MAX_BUDGET_LENGTH = 10_000_000;
export const MAX_VERSION_RANGES = 32;
/** A range bound as the SDKs read it. */
const VERSION = /^v?[0-9A-Za-z][0-9A-Za-z.+_~-]{0,63}$/;
const TITLE_MAX = 200;

export type GuardRuntime = "node" | "python";
const RUNTIME_OF: Record<string, GuardRuntime> = { npm: "node", pypi: "python" };
/** The ecosystems guards are made for. */
export const GUARD_ECOSYSTEMS = Object.keys(RUNTIME_OF);

/** A CVE function guard as the signed config's `sinks` list carries it. */
export type CveGuardRule = {
	id: string;
	title: string;
	cves: string[];
	runtimes: GuardRuntime[];
	module: string;
	target: string;
	check: GuardCheck;
	arg: number;
	field?: string;
	dialect?: "mysql" | "postgres" | "sqlite" | "mssql" | "generic";
	op?: "read" | "write" | "append" | "delete" | "rename" | "list" | "open";
	format?: "pickle" | "marshal" | "yaml" | "jsonpickle" | "node_serialize" | "funcster" | "binaryformatter" | "typename";
	resolvesExternal?: boolean;
	/** budget: a request-input string longer than this reaching the function is a finding (required, 1..10,000,000). */
	maxLength?: number;
	/** budget: report a call slower than this (report only). */
	maxMs?: number;
	/** input: the least verbatim request input that counts (default 8). */
	minLength?: number;
	/** input: the input must match this portable pattern. */
	pattern?: string;
	/** Half-open [from, to) ranges in the package's version order; absent: every version. */
	versions?: [string, string][];
	action: "monitor";
};

/** A function OSV names for one affected package: the module as the app loads it and the dotted target. */
export type AffectedFunction = { module: string; target: string };

/** What the generator reads of an advisory. `functions`: OSV's, per package (normalized name). */
export type GuardAdvisory = {
	id: string;
	aliases: string[];
	ecosystem: string;
	packages: string[];
	title: string;
	ranges: [string, string | null][];
	cwe?: string[];
	functions?: (AffectedFunction & { package: string })[];
};

/** A guard for one package of an exposure. */
export type ExposureGuard = { package: string; source: "curated" | "osv"; rule: CveGuardRule };

type CuratedEntry = {
	ids: string[];
	ecosystem: string;
	package: string;
	module: string;
	target: string;
	check: GuardCheck;
	arg?: number;
	field?: string;
	op?: CveGuardRule["op"];
	format?: CveGuardRule["format"];
	dialect?: CveGuardRule["dialect"];
	maxLength?: number;
	cwe?: string[];
	title: string;
};

export const CURATED_GUARDS = (curatedJson as unknown as { version: string; functions: CuratedEntry[] }).functions;

// ------------------------------------------------------------------ checks

/** CWE number -> check, most specific first. Anything else is `input`. */
const CWE_CHECKS: [number[], GuardCheck][] = [
	[[1321], "proto"],
	[[1333, 400, 770], "budget"],
	[[94, 95], "code"],
	[[78], "command"],
	[[22], "path"],
	[[918], "ssrf"],
	[[502], "deser"],
	[[611], "xml"],
	[[89], "sql"],
	[[943], "nosql"],
];

/** The check for a function OSV names, from the advisory's CWE ids (only ever used once a function is known). */
export function checkForCwe(cwe: string[] | undefined): GuardCheck {
	const numbers = new Set((cwe ?? []).map((c) => Number(/^CWE-(\d{1,5})$/i.exec(String(c).trim())?.[1])).filter((n) => Number.isInteger(n)));
	for (const [list, check] of CWE_CHECKS) if (list.some((n) => numbers.has(n))) return check;
	return "input";
}

// --------------------------------------------------------------------- ids

/** FNV-1a, 32 bits, as hex: a short stable suffix that keeps clipped ids apart. */
function fnv(text: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, "0");
}

const slug = (text: string) =>
	text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");

/**
 * The advisory ids a guard carries: its CVE ids (its id first when it is
 * one), then its GitHub advisory ids, at most 16; empty when it has neither
 * (no guard then: the SDKs accept only those).
 */
export function guardCves(advisory: Pick<GuardAdvisory, "id" | "aliases">): string[] {
	const all = [advisory.id, ...advisory.aliases].map((s) => String(s).trim());
	const cves = all.map((s) => s.toUpperCase()).filter((s) => GUARD_CVE.test(s));
	const ghsa = all.filter((s) => /^ghsa-/i.test(s)).map((s) => `GHSA${s.slice(4).toLowerCase()}`).filter((s) => GUARD_GHSA.test(s));
	return Array.from(new Set([...cves, ...ghsa])).slice(0, MAX_GUARD_CVES);
}

/**
 * `guard.<advisory>.<module>_<target>`, lower-case words, at most 59
 * characters: the function part is clipped and given a hash of the whole so
 * two long names stay apart.
 */
export function guardId(advisory: string, module: string, target: string): string {
	const adv = (slug(advisory) || "advisory").slice(0, 40);
	const full = slug(`${module}_${target}`) || "function";
	const room = GUARD_ID_MAX - "guard.".length - adv.length - 1;
	const fn = full.length <= room ? full : `${full.slice(0, Math.max(1, room - 7)).replace(/_+$/, "")}_${fnv(full).slice(0, 6)}`;
	return `guard.${adv}.${fn}`;
}

/** The advisory's ranges as `versions`; undefined (every version) when one has no upper bound or none is readable. */
export function guardVersions(ranges: [string, string | null][]): [string, string][] | undefined {
	if (!ranges.length || ranges.length > MAX_VERSION_RANGES) return undefined;
	const out = ranges.filter((r): r is [string, string] => VERSION.test(r[0]) && typeof r[1] === "string" && VERSION.test(r[1]));
	// A range left out would leave those versions unguarded: every version instead.
	return out.length === ranges.length ? out.map(([a, b]) => [a, b]) : undefined;
}

// --------------------------------------------------------------- validation

const PORTABLE_UNSUPPORTED = /\\[1-9]|\\k<|\(\?[=!]|\(\?<[=!]/;
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * One guard, checked; null when any field is invalid. The fields every sink
 * rule has are checked by parseSinkRule (the SDKs' own rules); the guard
 * fields here, as the contract gives them.
 */
export function parseGuardRule(raw: unknown): CveGuardRule | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (!isGuardId(r.id) || typeof r.title !== "string" || !r.title || r.title.length > TITLE_MAX) return null;
	if (r.action !== "monitor") return null;
	if (!(GUARD_CHECKS as readonly unknown[]).includes(r.check)) return null;
	if (!Array.isArray(r.runtimes) || !r.runtimes.length || !r.runtimes.every((x) => x === "node" || x === "python")) return null;
	if (!Array.isArray(r.cves) || !r.cves.length || r.cves.length > MAX_GUARD_CVES || !r.cves.every((c) => typeof c === "string" && (GUARD_CVE.test(c) || GUARD_GHSA.test(c)))) return null;
	const own = r.check === "proto" || r.check === "budget" || r.check === "input";
	// The shared fields; a guard-only check stands in as `code`, which has no fields of its own.
	const base = parseSinkRule({ ...r, check: own ? "code" : r.check, ...(own ? { format: undefined } : {}) });
	if (!base) return null;
	if (own && r.format !== undefined) return null;
	const rule: CveGuardRule = {
		id: base.id,
		title: r.title,
		cves: [...(r.cves as string[])],
		runtimes: [...(r.runtimes as GuardRuntime[])],
		module: base.module,
		target: base.target,
		check: r.check as GuardCheck,
		arg: base.arg,
		action: "monitor",
	};
	if (base.field) rule.field = base.field;
	if (base.dialect) rule.dialect = base.dialect;
	if (base.op) rule.op = base.op;
	if (base.format) rule.format = base.format;
	if (base.resolvesExternal !== undefined) rule.resolvesExternal = base.resolvesExternal;
	if (r.check === "budget") {
		if (!isInt(r.maxLength, 1, MAX_BUDGET_LENGTH)) return null;
		rule.maxLength = r.maxLength;
		if (r.maxMs !== undefined) {
			if (!isInt(r.maxMs, 1, 600_000)) return null;
			rule.maxMs = r.maxMs;
		}
	} else if (r.maxLength !== undefined || r.maxMs !== undefined) return null;
	if (r.check === "input") {
		if (r.minLength !== undefined) {
			if (!isInt(r.minLength, 1, 4096)) return null;
			rule.minLength = r.minLength;
		}
		if (r.pattern !== undefined) {
			if (typeof r.pattern !== "string" || !r.pattern || r.pattern.length > 1024 || PORTABLE_UNSUPPORTED.test(r.pattern)) return null;
			try {
				new RegExp(r.pattern);
			} catch {
				return null;
			}
			rule.pattern = r.pattern;
		}
	} else if (r.minLength !== undefined || r.pattern !== undefined) return null;
	if (r.versions !== undefined) {
		if (!Array.isArray(r.versions) || r.versions.length > MAX_VERSION_RANGES) return null;
		const versions: [string, string][] = [];
		for (const v of r.versions) {
			if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== "string" || typeof v[1] !== "string" || !VERSION.test(v[0]) || !VERSION.test(v[1])) return null;
			versions.push([v[0], v[1]]);
		}
		// An empty list always applies, as an absent one does.
		if (versions.length) rule.versions = versions;
	}
	return rule;
}

// ------------------------------------------------------------- OSV functions

const SEGMENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const PY_SEGMENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NPM_MODULE = /^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(\/[\w.-]+)*$/i;
const MAX_OSV_FUNCTIONS = 20;

/** A target of at most 4 segments, none that the SDKs refuse. */
const okTarget = (segments: string[]) => segments.length >= 1 && segments.length <= 4 && segments.every((s) => SEGMENT.test(s) && s !== "__proto__" && s !== "constructor");

/** A fully qualified Python name: the module up to the first class (a capitalized segment) or the last segment, then the target. */
function pythonFunction(name: string): AffectedFunction | null {
	const segments = name.split(".");
	if (segments.length < 2 || !segments.every((s) => PY_SEGMENT.test(s))) return null;
	let split = segments.findIndex((s, i) => i > 0 && /^[A-Z]/.test(s));
	if (split < 0) split = segments.length - 1;
	const target = segments.slice(split);
	return okTarget(target) ? { module: segments.slice(0, split).join("."), target: target.join(".") } : null;
}

/** An npm name: `<package>.<target>` or a bare target of the package's main module. */
function npmFunction(name: string, pkg: string): AffectedFunction | null {
	const rest = name.toLowerCase().startsWith(`${pkg.toLowerCase()}.`) ? name.slice(pkg.length + 1) : name;
	const target = rest.split(".");
	return NPM_MODULE.test(pkg) && okTarget(target) ? { module: pkg, target: rest } : null;
}

/**
 * The functions one OSV `affected[]` entry names, for npm and PyPI:
 * ecosystem_specific.affected_functions, ecosystem_specific.imports[].symbols
 * (the module is the import path) and database_specific.affected_functions.
 * Untrusted input: every name is checked, at most 20.
 */
export function osvAffectedFunctions(affected: unknown, ecosystem: string, pkg: string): AffectedFunction[] {
	if (!RUNTIME_OF[ecosystem] || !affected || typeof affected !== "object") return [];
	const a = affected as { ecosystem_specific?: unknown; database_specific?: unknown };
	const out = new Map<string, AffectedFunction>();
	const add = (f: AffectedFunction | null) => {
		if (f && out.size < MAX_OSV_FUNCTIONS) out.set(`${f.module}\u0000${f.target}`, f);
	};
	const named = (raw: unknown) => {
		for (const n of Array.isArray(raw) ? raw.slice(0, 50) : []) {
			if (typeof n !== "string" || n.length > 200) continue;
			add(ecosystem === "pypi" ? pythonFunction(n.trim()) : npmFunction(n.trim(), pkg));
		}
	};
	for (const section of [a.ecosystem_specific, a.database_specific]) {
		if (!section || typeof section !== "object" || Array.isArray(section)) continue;
		const s = section as { affected_functions?: unknown; imports?: unknown };
		named(s.affected_functions);
		for (const imp of Array.isArray(s.imports) ? s.imports.slice(0, 20) : []) {
			const path = typeof (imp as { path?: unknown })?.path === "string" ? ((imp as { path: string }).path as string).trim() : "";
			const moduleOk = ecosystem === "pypi" ? path.split(".").every((p) => PY_SEGMENT.test(p)) : NPM_MODULE.test(path);
			if (!path || path.length > 200 || !moduleOk) continue;
			for (const sym of Array.isArray((imp as { symbols?: unknown }).symbols) ? ((imp as { symbols: unknown[] }).symbols as unknown[]).slice(0, 50) : []) {
				if (typeof sym !== "string") continue;
				const target = sym.trim().split(".");
				if (okTarget(target)) add({ module: path, target: target.join(".") });
			}
		}
	}
	return Array.from(out.values());
}

// --------------------------------------------------------------- generation

function ruleOf(advisory: GuardAdvisory, fn: { module: string; target: string }, spec: Omit<Partial<CveGuardRule>, "id">, title: string, runtime: GuardRuntime, versions: [string, string][] | undefined): CveGuardRule | null {
	const cves = guardCves(advisory);
	if (!cves.length) return null;
	const raw: Record<string, unknown> = {
		id: guardId(cves[0], fn.module, fn.target),
		title: `${title} (${cves[0]})`.slice(0, TITLE_MAX),
		cves,
		runtimes: [runtime],
		module: fn.module,
		target: fn.target,
		arg: 0,
		...spec,
		action: "monitor",
		...(versions ? { versions } : {}),
	};
	return parseGuardRule(raw);
}

/**
 * The guards for one advisory, per affected package: the curated map's for
 * its ids, then OSV's named functions checked by its CWE ids. Empty for an
 * ecosystem without sink rules, or when no function is named.
 */
export function guardsForAdvisory(advisory: GuardAdvisory, curated: CuratedEntry[] = CURATED_GUARDS): ExposureGuard[] {
	const runtime = RUNTIME_OF[advisory.ecosystem];
	if (!runtime) return [];
	const ids = new Set([advisory.id, ...advisory.aliases].map((s) => String(s).toUpperCase()));
	const packages = new Set(advisory.packages.map((p) => normalisePackage(advisory.ecosystem, p)));
	const versions = guardVersions(advisory.ranges);
	const out: ExposureGuard[] = [];
	const seen = new Set<string>();
	const push = (pkg: string, source: ExposureGuard["source"], rule: CveGuardRule | null) => {
		if (!rule || out.length >= MAX_GUARDS_PER_ADVISORY) return;
		const key = `${rule.module}\u0000${rule.target}`;
		if (seen.has(key)) return;
		// Two functions whose ids clip to the same text: the second gets its own suffix.
		const clash = out.some((g) => g.rule.id === rule.id);
		const final = clash ? parseGuardRule({ ...rule, id: guardId(rule.cves[0], `${rule.module}_${fnv(key).slice(0, 4)}`, rule.target) }) : rule;
		if (!final) return;
		seen.add(key);
		out.push({ package: pkg, source, rule: final });
	};
	for (const entry of curated) {
		const pkg = normalisePackage(entry.ecosystem, entry.package);
		if (entry.ecosystem !== advisory.ecosystem || !packages.has(pkg) || !entry.ids.some((id) => ids.has(id.toUpperCase()))) continue;
		const spec: Omit<Partial<CveGuardRule>, "id"> = { check: entry.check, arg: entry.arg ?? 0 };
		if (entry.field) spec.field = entry.field;
		if (entry.op) spec.op = entry.op;
		if (entry.format) spec.format = entry.format;
		if (entry.dialect) spec.dialect = entry.dialect;
		if (entry.check === "budget") spec.maxLength = entry.maxLength ?? DEFAULT_BUDGET_LENGTH;
		push(pkg, "curated", ruleOf(advisory, entry, spec, entry.title, runtime, versions));
	}
	let check = checkForCwe(advisory.cwe);
	// A deserialization check needs the format, which OSV does not name.
	if (check === "deser") check = "input";
	for (const f of advisory.functions ?? []) {
		const pkg = normalisePackage(advisory.ecosystem, f.package);
		if (!packages.has(pkg)) continue;
		const spec: Omit<Partial<CveGuardRule>, "id"> = { check, arg: 0, ...(check === "budget" ? { maxLength: DEFAULT_BUDGET_LENGTH } : {}) };
		push(pkg, "osv", ruleOf(advisory, f, spec, `${pkg} ${f.target}: ${advisory.title}`, runtime, versions));
	}
	return out;
}

/** The guards of an exposure for one of its packages (normalized name). */
export function guardsForPackage(guards: ExposureGuard[] | undefined, ecosystem: string, pkg: string): CveGuardRule[] {
	const name = normalisePackage(ecosystem, pkg);
	return (guards ?? []).filter((g) => g.package === name).map((g) => g.rule);
}
