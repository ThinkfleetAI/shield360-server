import { compareVersions } from "@/lib/security/rasp/advisories";
// SHIELD: virtual patching, OS layer — feed advisories for OS packages.
import { compareOsVersions, isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import { RASP_ECOSYSTEMS, type RaspEcosystem } from "@/lib/security/rasp/types";
import { mergeCatalog, type PatchCatalog } from "./merge";
import type { FeedAdvisory, FeedEdgePack, FeedSdkRule, PatchFeedBody, PatchFeedSample } from "./types";

// SHIELD: virtual patching — every check a feed body must pass before it is
// stored, the same rules the bundled lists obey (and the same limits Edge's
// validPack in cli/internal/edge/platform_waf.go applies). One error rejects
// the whole feed; the error names the field. Pure.
//
// What cannot be checked here: that a pack compiles in Coraza and that its
// hits match and its misses do not. The release tests do that for the
// bundled packs (cli/internal/edge/platform_waf_monorepo_test.go); for a feed
// pack scripts/patch-feed/sign.mjs runs them (cli/cmd/shield360-packtest)
// and refuses to sign on a failure, and Edge drops a pack that does not
// compile on its own (pack_isolation.go).

export type FeedError = { field: string; reason: string };
export type FeedValidation = { ok: true; body: PatchFeedBody } | ({ ok: false } & FeedError);

export const MAX_FEED_EDGE_PACKS = 200;
export const MAX_FEED_ADVISORIES = 1000;
export const MAX_FEED_SDK_RULES = 200;
/** Edge's limits (platform_waf.go maxPackRules, maxPackRuleBytes). */
export const MAX_PACK_RULES = 200;
export const MAX_PACK_RULE_BYTES = 4096;
export const MAX_PACK_SAMPLES = 20;
export const PACK_RULE_ID_MIN = 88000000;
export const PACK_RULE_ID_MAX = 88999999;
/** Edge's pack id (platform_waf.go validPack: feedNameRe). */
export const PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const VERSION = /^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const CVE = /^CVE-\d{4}-\d{4,7}$/;
/** SHIELD: virtual patching — a pack names its advisory by CVE id, or by GitHub advisory id when there is no CVE (GHSA-2464-fhr4-w9xw has none). */
const PACK_ADVISORY_ID = /^(?:CVE-\d{4}-\d{4,7}|GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})$/;
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const PACKAGE = /^[^\s\u0000-\u001f\u007f]{1,214}$/;
const SDK_RULE_ID = /^vp\.[a-z0-9][a-z0-9._-]{0,55}$/;
const HEADER_TARGET = /^header:[a-z0-9-]{1,64}$/;
const METHOD = /^[A-Z]{3,10}$/;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const RUNTIMES = ["node", "python", "go", "dotnet", "java", "php", "rust"];
const TARGETS = ["method", "path", "query", "cookie", "body", "request"];
const OPS = ["present", "equals", "contains_any", "regex"];
const RULE_KEYS = new Set(["id", "title", "cves", "references", "severity", "example", "runtimes", "runtimeVersions", "action", "match", "confirmation", "note"]);
const ADVISORY_KEYS = new Set(["id", "aliases", "ecosystem", "packages", "severity", "title", "ranges", "references", "virtualPatch", "edgePack", "cwe"]);
/** SHIELD: generic protection — a CWE id as advisories carry it. */
const CWE_ID = /^CWE-\d{1,5}$/;
const PACK_KEYS = new Set(["id", "cve", "title", "description", "rules", "hits", "misses"]);
const SAMPLE_KEYS = new Set(["path", "method", "headers", "body"]);

class Invalid extends Error {
	constructor(
		readonly field: string,
		readonly reason: string
	) {
		super(reason);
	}
}

function fail(field: string, reason: string): never {
	throw new Invalid(field, reason);
}

function isObject(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function object(v: unknown, field: string, keys?: Set<string>): Record<string, unknown> {
	if (!isObject(v)) fail(field, "not_an_object");
	if (keys) for (const k of Object.keys(v)) if (!keys.has(k)) fail(`${field}.${k}`, "unknown_field");
	return v;
}

function array(v: unknown, field: string, min: number, max: number): unknown[] {
	if (!Array.isArray(v)) fail(field, "not_a_list");
	if (v.length < min) fail(field, "too_few");
	if (v.length > max) fail(field, "too_many");
	return v;
}

function text(v: unknown, field: string, max: number, min = 1): string {
	if (typeof v !== "string") fail(field, "not_a_string");
	if (v.length < min) fail(field, "empty");
	if (v.length > max) fail(field, "too_long");
	if (CONTROL.test(v)) fail(field, "control_character");
	return v;
}

function matching(v: unknown, field: string, re: RegExp): string {
	if (typeof v !== "string" || !re.test(v)) fail(field, "invalid_format");
	return v;
}

function oneOf(v: unknown, field: string, values: readonly string[]): string {
	if (typeof v !== "string" || !values.includes(v)) fail(field, "unknown_value");
	return v;
}

function bool(v: unknown, field: string): boolean {
	if (typeof v !== "boolean") fail(field, "not_a_boolean");
	return v;
}

function httpsUrl(v: unknown, field: string): string {
	const s = text(v, field, 2048);
	let url: URL;
	try {
		url = new URL(s);
	} catch {
		fail(field, "not_a_url");
	}
	if (url.protocol !== "https:" || url.username || url.password) fail(field, "not_https");
	return s;
}

function strings(v: unknown, field: string, max: number, check: (s: unknown, f: string) => string, min = 0): string[] {
	const list = array(v, field, min, max).map((s, i) => check(s, `${field}[${i}]`));
	if (new Set(list).size !== list.length) fail(field, "duplicate");
	return list;
}

function withdrawn(raw: Record<string, unknown>, field: string, id: RegExp) {
	for (const k of Object.keys(raw)) if (k !== "id" && k !== "withdrawn") fail(`${field}.${k}`, "unknown_field");
	return { id: matching(raw.id, `${field}.id`, id), withdrawn: true as const };
}

/** SHIELD: virtual patching, OS layer — an OS ecosystem's versions in its own order (dpkg, apk); others in the generic one. */
const compareFor = (ecosystem: string | undefined) => (a: string, b: string) => (ecosystem && isOsEcosystem(ecosystem) ? compareOsVersions(ecosystem, a, b) : compareVersions(a, b));

function version(v: unknown, field: string, ecosystem?: string): string {
	const s = text(v, field, 64);
	if (compareFor(ecosystem)(s, s) === null) fail(field, "not_a_version");
	return s;
}

/** Half-open [from, to) version ranges; `open` allows a null upper bound. */
function ranges(v: unknown, field: string, open: boolean, ecosystem?: string): [string, string | null][] {
	const compare = compareFor(ecosystem);
	return array(v, field, 1, 50).map((r, i) => {
		const f = `${field}[${i}]`;
		if (!Array.isArray(r) || r.length !== 2) fail(f, "not_a_range");
		const low = version(r[0], `${f}[0]`, ecosystem);
		if (r[1] === null) {
			if (!open) fail(`${f}[1]`, "not_a_version");
			return [low, null];
		}
		const high = version(r[1], `${f}[1]`, ecosystem);
		if ((compare(low, high) ?? 0) >= 0) fail(f, "empty_range");
		return [low, high];
	});
}

// --- Edge rule packs ---------------------------------------------------------

/** One SecRule/SecAction directive, confined to the pack id range; returns its rule id. */
export function checkPackRule(rule: unknown, field: string): number {
	const r = text(rule, field, MAX_PACK_RULE_BYTES);
	if (/[\r\n]/.test(r)) fail(field, "multiple_lines");
	if (!r.startsWith("SecRule ") && !r.startsWith("SecAction ")) fail(field, "not_a_rule_directive");
	const low = r.toLowerCase();
	// Packs add checks; they never turn the engine or other rules off, run programs or pull in
	// files (an Include directive is refused above: one SecRule/SecAction per string, one line).
	if (low.includes("ctl:") || low.includes("exec:") || low.includes("ruleengine") || /^\s*include\b/.test(low)) fail(field, "forbidden_action");
	const ids = [...r.matchAll(/(?:^|[,"'\s])id:(\d+)/g)];
	if (ids.length !== 1) fail(field, ids.length ? "multiple_ids" : "no_id");
	const id = Number(ids[0][1]);
	if (id < PACK_RULE_ID_MIN || id > PACK_RULE_ID_MAX) fail(field, "rule_id_out_of_range");
	return id;
}

function sample(v: unknown, field: string): PatchFeedSample {
	const s = object(v, field, SAMPLE_KEYS);
	const path = text(s.path, `${field}.path`, 2048);
	if (!path.startsWith("/")) fail(`${field}.path`, "invalid_format");
	const out: PatchFeedSample = { path };
	if (s.method !== undefined) out.method = matching(s.method, `${field}.method`, METHOD);
	if (s.headers !== undefined) {
		const h = object(s.headers, `${field}.headers`);
		if (Object.keys(h).length > 50) fail(`${field}.headers`, "too_many");
		out.headers = {};
		for (const [k, value] of Object.entries(h)) {
			matching(k, `${field}.headers`, /^[A-Za-z0-9-]{1,64}$/);
			out.headers[k] = text(value, `${field}.headers.${k}`, 4096, 0);
		}
	}
	if (s.body !== undefined) out.body = text(s.body, `${field}.body`, 64 * 1024, 0);
	return out;
}

function edgePack(v: unknown, field: string): FeedEdgePack {
	const raw = object(v, field);
	if (raw.withdrawn !== undefined) {
		if (raw.withdrawn !== true) fail(`${field}.withdrawn`, "must_be_true");
		return withdrawn(raw, field, PACK_ID);
	}
	object(raw, field, PACK_KEYS);
	const id = matching(raw.id, `${field}.id`, PACK_ID);
	const cve = raw.cve === "" ? "" : matching(raw.cve, `${field}.cve`, PACK_ADVISORY_ID);
	const rules = array(raw.rules, `${field}.rules`, 1, MAX_PACK_RULES).map((r, i) => {
		checkPackRule(r, `${field}.rules[${i}]`);
		return r as string;
	});
	const hits = array(raw.hits, `${field}.hits`, 1, MAX_PACK_SAMPLES).map((s, i) => sample(s, `${field}.hits[${i}]`));
	const misses = array(raw.misses, `${field}.misses`, 1, MAX_PACK_SAMPLES).map((s, i) => sample(s, `${field}.misses[${i}]`));
	return {
		id,
		cve,
		rules,
		...(raw.title !== undefined ? { title: text(raw.title, `${field}.title`, 120) } : {}),
		...(raw.description !== undefined ? { description: text(raw.description, `${field}.description`, 500) } : {}),
		hits,
		misses,
	};
}

// --- Advisories ----------------------------------------------------------------

function advisory(v: unknown, field: string): FeedAdvisory {
	const raw = object(v, field);
	if (raw.withdrawn !== undefined) {
		if (raw.withdrawn !== true) fail(`${field}.withdrawn`, "must_be_true");
		return withdrawn(raw, field, ADVISORY_ID);
	}
	object(raw, field, ADVISORY_KEYS);
	// SHIELD: virtual patching, OS layer — an OS package advisory ("debian:12", "ubuntu:24.04", "alpine:v3.20"), matched
	// against the controller's OS inventory. It may name an Edge pack (an exploit that arrives in HTTP traffic), never an
	// SDK rule: no SDK runs inside an OS library.
	const os = typeof raw.ecosystem === "string" && isOsEcosystem(raw.ecosystem);
	const ecosystem = os ? (raw.ecosystem as string) : oneOf(raw.ecosystem, `${field}.ecosystem`, RASP_ECOSYSTEMS);
	if (os && raw.virtualPatch !== undefined) fail(`${field}.virtualPatch`, "not_for_os_package");
	return {
		id: matching(raw.id, `${field}.id`, ADVISORY_ID),
		aliases: strings(raw.aliases, `${field}.aliases`, 20, (s, f) => matching(s, f, ADVISORY_ID)),
		ecosystem: ecosystem as RaspEcosystem,
		packages: strings(raw.packages, `${field}.packages`, 20, (s, f) => matching(s, f, PACKAGE), 1),
		severity: oneOf(raw.severity, `${field}.severity`, SEVERITIES),
		title: text(raw.title, `${field}.title`, 300),
		ranges: ranges(raw.ranges, `${field}.ranges`, true, ecosystem),
		references: strings(raw.references, `${field}.references`, 20, httpsUrl),
		...(raw.virtualPatch !== undefined ? { virtualPatch: matching(raw.virtualPatch, `${field}.virtualPatch`, SDK_RULE_ID) } : {}),
		...(raw.edgePack !== undefined ? { edgePack: matching(raw.edgePack, `${field}.edgePack`, PACK_ID) } : {}),
		...(raw.cwe !== undefined ? { cwe: strings(raw.cwe, `${field}.cwe`, 10, (s, f) => matching(s, f, CWE_ID)) } : {}),
	};
}

// --- SDK virtual-patch rules ---------------------------------------------------

/** A pattern every SDK's engine reads the same way: no backreferences or lookaround (sdk/rasp/README.md). */
function portablePattern(v: unknown, field: string): string {
	const p = text(v, field, 1024);
	if (/\\[1-9]|\\k<|\(\?[=!]|\(\?<[=!]/.test(p)) fail(field, "unsupported_pattern");
	try {
		new RegExp(p);
	} catch {
		fail(field, "invalid_pattern");
	}
	return p;
}

function condition(v: unknown, field: string): Record<string, unknown> {
	const c = object(v, field, new Set(["target", "op", "values", "value", "ignoreCase"]));
	const target = typeof c.target === "string" && HEADER_TARGET.test(c.target) ? c.target : oneOf(c.target, `${field}.target`, TARGETS);
	const op = oneOf(c.op, `${field}.op`, OPS);
	const out: Record<string, unknown> = { target, op };
	if (op === "present") {
		if (c.values !== undefined || c.value !== undefined) fail(field, "unexpected_value");
	} else if (op === "regex") {
		if (c.values !== undefined) fail(`${field}.values`, "unexpected_value");
		out.value = portablePattern(c.value, `${field}.value`);
	} else {
		if (c.value !== undefined) fail(`${field}.value`, "unexpected_value");
		out.values = strings(c.values, `${field}.values`, 50, (s, f) => text(s, f, 256), 1);
	}
	if (c.ignoreCase !== undefined) out.ignoreCase = bool(c.ignoreCase, `${field}.ignoreCase`);
	return out;
}

function sdkRule(v: unknown, field: string): FeedSdkRule {
	const raw = object(v, field);
	if (raw.withdrawn !== undefined) {
		if (raw.withdrawn !== true) fail(`${field}.withdrawn`, "must_be_true");
		return withdrawn(raw, field, SDK_RULE_ID);
	}
	object(raw, field, RULE_KEYS);
	const id = matching(raw.id, `${field}.id`, SDK_RULE_ID);
	// Route patches are the decision queue's (rasp/route-patches.ts).
	if (id.startsWith("vp.route.")) fail(`${field}.id`, "reserved_id");
	const out: FeedSdkRule = {
		id,
		title: text(raw.title, `${field}.title`, 200),
		cves: strings(raw.cves, `${field}.cves`, 20, (s, f) => matching(s, f, CVE)),
		...(raw.references !== undefined ? { references: strings(raw.references, `${field}.references`, 20, httpsUrl) } : {}),
		severity: oneOf(raw.severity, `${field}.severity`, SEVERITIES),
		example: raw.example === undefined ? false : bool(raw.example, `${field}.example`),
	};
	if (raw.runtimes !== undefined) out.runtimes = strings(raw.runtimes, `${field}.runtimes`, RUNTIMES.length, (s, f) => oneOf(s, f, RUNTIMES), 1);
	if (raw.runtimeVersions !== undefined) {
		const rv = object(raw.runtimeVersions, `${field}.runtimeVersions`);
		const versions: Record<string, [string, string | null][]> = {};
		for (const [runtime, list] of Object.entries(rv)) {
			oneOf(runtime, `${field}.runtimeVersions`, RUNTIMES);
			versions[runtime] = ranges(list, `${field}.runtimeVersions.${runtime}`, false);
		}
		out.runtimeVersions = versions;
	}
	out.action = oneOf(raw.action, `${field}.action`, ["block", "monitor"]);
	out.match = array(raw.match, `${field}.match`, 1, 10).map((c, i) => condition(c, `${field}.match[${i}]`));
	if (raw.confirmation !== undefined) out.confirmation = text(raw.confirmation, `${field}.confirmation`, 1000);
	if (raw.note !== undefined) out.note = text(raw.note, `${field}.note`, 1000);
	return out;
}

function unique(list: { id: string }[], field: string) {
	const seen = new Set<string>();
	list.forEach((entry, i) => {
		if (seen.has(entry.id)) fail(`${field}[${i}].id`, "duplicate");
		seen.add(entry.id);
	});
}

/**
 * A feed body, checked in full, or the first error. `bundled` is the catalog
 * the feed is merged over: rule ids must stay unique in the merged packs, and
 * an advisory's virtualPatch must name a rule in the merged SDK rules.
 */
export function validateFeedBody(raw: unknown, bundled: PatchCatalog): FeedValidation {
	try {
		const b = object(raw, "body", new Set(["version", "publishedAt", "advisories", "edgePacks", "sdkRules"]));
		const versionText = matching(b.version, "body.version", VERSION);
		const publishedAt = matching(b.publishedAt, "body.publishedAt", ISO_TIME);
		if (Number.isNaN(Date.parse(publishedAt))) fail("body.publishedAt", "invalid_format");
		const edgePacks = array(b.edgePacks ?? [], "body.edgePacks", 0, MAX_FEED_EDGE_PACKS).map((p, i) => edgePack(p, `body.edgePacks[${i}]`));
		const advisories = array(b.advisories ?? [], "body.advisories", 0, MAX_FEED_ADVISORIES).map((a, i) => advisory(a, `body.advisories[${i}]`));
		const sdkRules = array(b.sdkRules ?? [], "body.sdkRules", 0, MAX_FEED_SDK_RULES).map((r, i) => sdkRule(r, `body.sdkRules[${i}]`));
		unique(edgePacks, "body.edgePacks");
		unique(advisories, "body.advisories");
		unique(sdkRules, "body.sdkRules");
		const body: PatchFeedBody = { version: versionText, publishedAt, advisories, edgePacks, sdkRules };

		const merged = mergeCatalog(bundled, body);
		if (merged.edgePacks.length > MAX_FEED_EDGE_PACKS) fail("body.edgePacks", "too_many");
		// Rule ids unique across every pack in force: Coraza refuses a duplicate and would drop the route's WAF update.
		const owner = new Map<number, string>();
		for (const pack of merged.edgePacks) {
			for (const rule of pack.rules) {
				const id = checkPackRule(rule, `edgePacks.${pack.id}`);
				const other = owner.get(id);
				if (other !== undefined) {
					const i = edgePacks.findIndex((p) => p.id === pack.id || p.id === other);
					fail(i >= 0 ? `body.edgePacks[${i}].rules` : "body.edgePacks", "duplicate_rule_id");
				}
				owner.set(id, pack.id);
			}
		}
		const ruleIds = new Set(merged.sdkRules.map((r) => r.id));
		const packIds = new Set(merged.edgePacks.map((p) => p.id));
		merged.advisories.forEach((a) => {
			if (a.virtualPatch && !ruleIds.has(a.virtualPatch)) {
				const i = advisories.findIndex((x) => x.id === a.id);
				fail(i >= 0 ? `body.advisories[${i}].virtualPatch` : "body.sdkRules", "unknown_virtual_patch");
			}
			// SHIELD: virtual patching — an advisory's Edge pack must be in force (exposure matching links them).
			if (a.edgePack && !packIds.has(a.edgePack)) {
				const i = advisories.findIndex((x) => x.id === a.id);
				fail(i >= 0 ? `body.advisories[${i}].edgePack` : "body.edgePacks", "unknown_edge_pack");
			}
		});
		return { ok: true, body };
	} catch (error) {
		if (error instanceof Invalid) return { ok: false, field: error.field, reason: error.reason };
		throw error;
	}
}
