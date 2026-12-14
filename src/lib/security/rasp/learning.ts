import getMessage from "@/constants/messages";
import { ch, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { appNameOf } from "@/lib/security/app-identity";
import { RASP_CUSTOM_RULE_LIMITS, RASP_CUSTOM_RULE_PREFIX, parseCustomRule, type RaspCustomRule } from "./custom-rules";
import { isRaspRouteTemplate } from "./events";
import { allowListFor, effectiveMode, queueKeyString, type AllowListName } from "./queue";
import { normaliseCommand, normaliseFileRoot, normaliseHost } from "./settings";
import { BUILT_IN_RASP_DEFAULTS, effectiveRaspSettings, type RaspDefaults } from "./defaults-shared";
import { NEVER_BLOCKS, defaultRaspSettings, isRaspAttackType, type RaspAttackType, type RaspMode, type RaspSettings } from "./types";

// SHIELD: RASP learning mode — learns each app's normal behaviour per route
// from what is already reported and turns it into suggestions a person
// accepts or dismisses in the decision queue (queue.ts). Nothing is applied
// here: accepting goes through the queue's decision paths, which sign the
// change into the app's config, audit it and make it undoable.
//
// What is learned, per app and route, over a window (default 14 days):
//   - RASP events (monitored and blocked): which attack types and rules
//     fire, how often, on how many distinct days, with which methods and sinks;
//   - passive IAST findings: which routes carry input into which sinks;
//   - the app's own spans: the methods each route serves in normal traffic
//     and the hosts the app calls.
//
// Three kinds of suggestion come out:
//   allow — an allow-list entry for shell_spawn.shell, outbound.not_allowed
//           or path.outside_root reports that recur from one route, never
//           where another rule flagged the same route as an attack;
//   rule  — a custom rule from a safe template (a method guard), checked
//           with the shared parser;
//   mode  — block for an attack type that has had a steady stream of reports
//           and not one false positive over the window.
//
// Only masked data the platform already keeps is read: rules, routes,
// methods, sinks and counts, never an input value or a snippet.
//
// It fails closed: an allow entry or a rule is suggested only when the reads
// that could rule it out (attack presence, IAST findings, normal traffic)
// came back whole. A truncated or failed read means no suggestion of that
// kind this run, never "nothing was there".
//
// Pure: the store (learning-store.ts) does the reading and writing.

export const LEARNING_KINDS = ["allow", "rule", "mode"] as const;
export type LearningKind = (typeof LEARNING_KINDS)[number];
export const LEARNING_STATUSES = ["open", "accepted", "dismissed"] as const;
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

// ---- Thresholds ---------------------------------------------------------------

export type LearningThresholds = {
	enabled: boolean;
	/** Days of reports each run learns from. */
	windowDays: number;
	/** Reports (or requests) a pattern needs before anything is suggested. */
	minObservations: number;
	/** Distinct days a pattern must show up on. */
	minDistinctDays: number;
};

export const DEFAULT_LEARNING_THRESHOLDS: LearningThresholds = { enabled: true, windowDays: 14, minObservations: 20, minDistinctDays: 5 };

/** Bounds on thresholds. The window stays inside what spans are kept for (about 30 days). */
export const LEARNING_LIMITS = {
	windowDays: { min: 1, max: 30 },
	minObservations: { min: 1, max: 100_000 },
	minDistinctDays: { min: 1, max: 30 },
} as const;

export type ThresholdError = "malformed" | "enabled" | "windowDays" | "minObservations" | "minDistinctDays";

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Thresholds a request asks for, checked; a field left out keeps `current`. */
export function parseLearningThresholds(raw: unknown, current: LearningThresholds = DEFAULT_LEARNING_THRESHOLDS): { ok: true; thresholds: LearningThresholds } | { ok: false; error: ThresholdError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "malformed" };
	const b = raw as Record<string, unknown>;
	const next = { ...current };
	if (b.enabled !== undefined) {
		if (typeof b.enabled !== "boolean") return { ok: false, error: "enabled" };
		next.enabled = b.enabled;
	}
	for (const field of ["windowDays", "minObservations", "minDistinctDays"] as const) {
		if (b[field] === undefined) continue;
		const { min, max } = LEARNING_LIMITS[field];
		if (!isInt(b[field], min, max)) return { ok: false, error: field };
		next[field] = b[field] as number;
	}
	if (next.minDistinctDays > next.windowDays) return { ok: false, error: "minDistinctDays" };
	return { ok: true, thresholds: next };
}

/** A stored row read back; anything out of bounds falls back to the default. */
export function storedThresholds(row: Partial<LearningThresholds> | null | undefined): LearningThresholds {
	if (!row) return { ...DEFAULT_LEARNING_THRESHOLDS };
	const parsed = parseLearningThresholds(
		{ enabled: row.enabled, windowDays: row.windowDays, minObservations: row.minObservations, minDistinctDays: row.minDistinctDays },
		DEFAULT_LEARNING_THRESHOLDS
	);
	return parsed.ok ? parsed.thresholds : { ...DEFAULT_LEARNING_THRESHOLDS };
}

/** The learning window ending at `now`. */
export const learningWindow = (t: LearningThresholds, now = new Date()): Window => ({ start: new Date(now.getTime() - t.windowDays * 86_400_000), end: now }) as Window;

// ---- Observations -------------------------------------------------------------

/** RASP events of one app, attack type, rule and route over the window. */
export type EventGroup = {
	app: string;
	attack: RaspAttackType;
	rule: string;
	route: string;
	/** Every report, monitored and blocked (event counts folded). */
	events: number;
	blocked: number;
	days: number;
	/** Distinct days with a monitored report; defaults to `days` when absent. */
	monitoredDays?: number;
	/** The latest monitored report; defaults to `lastSeen` when absent. */
	monitoredLastSeen?: string;
	firstSeen: string;
	lastSeen: string;
	methods: string[];
	sinks: string[];
	/** SHIELD: RASP allow-list targets — the masked destinations the reports named, most frequent first (empty for older SDKs or apps that do not report them). */
	targets?: string[];
};
/** That an app's route had reports of an attack type in the window (the attack-presence read). */
export type AttackPresence = { app: string; route: string; attack: RaspAttackType; rule: string };
/** IAST findings of one app, route, rule and sink. */
export type VulnGroup = { app: string; route: string; rule: string; sink: string; count: number };
/** Server spans of one app, route and method: normal traffic. */
export type RouteTraffic = { app: string; route: string; method: string; requests: number; days: number };
/** Client spans of one app to one host. */
export type HostTraffic = { app: string; host: string; calls: number; days: number };

/** Which reads came back whole (not truncated, not failed). */
export type ObservationCompleteness = { events: boolean; flags: boolean; vulns: boolean; routes: boolean };
export const COMPLETE: ObservationCompleteness = { events: true, flags: true, vulns: true, routes: true };

export type LearningObservations = {
	events: EventGroup[];
	/** Attack presence by app, route and attack type, read apart from the ranked groups. */
	flags?: AttackPresence[];
	vulns: VulnGroup[];
	routes: RouteTraffic[];
	hosts: HostTraffic[];
	complete?: ObservationCompleteness;
};

export type LearningContext = {
	/** Each app's settings as it runs them; an app without a row has the environment defaults. */
	settings: Map<string, RaspSettings>;
	/** SHIELD: RASP environment defaults; absent: the contract's own. */
	defaults?: RaspDefaults;
	/** queueKeyString of every queue group with a decision in force. */
	activeKeys: Set<string>;
	/** False-positive decisions (allow or dismiss) made in the window, per app and attack type. */
	falsePositives: { app: string; attack: string }[];
	/** The environment's custom rules. */
	customRules: RaspCustomRule[];
};

// ---- Suggestions --------------------------------------------------------------

export type LearningEvidence = {
	/** Reports (allow, mode, method guard) or requests (first sink) the suggestion rests on. */
	observations: number;
	distinctDays: number;
	firstSeen: string;
	lastSeen: string;
	exampleRoute: string;
	windowDays: number;
	methods?: string[];
	sinks?: string[];
	blocked?: number;
	falsePositives?: number;
	/** Normal traffic (spans) on the route. */
	normalRequests?: number;
	normalMethods?: string[];
	/**
	 * Hosts the app calls that the allow-list does not hold, busiest first
	 * (outbound). Context for the reviewer only: never pre-filled, and left
	 * out when the app had any SSRF report or finding.
	 */
	candidates?: { host: string; calls: number; days: number }[];
	/** Routes of the attack type's reports (mode). */
	routes?: number;
	/** The destinations the allow-list rule's own reports named (masked by the SDK), most frequent first. */
	targets?: string[];
};

/**
 * Only the method guard: a request rule, so it runs on every request. A
 * "route first reaches a sink" rule cannot be written in the language — a
 * rule reading sink.* is a finding rule, run only after a built-in finding,
 * not on every sink call — so it waits for SDK-side observation.
 */
export type RuleTemplate = "method_guard";

export type LearningProposal =
	/**
	 * value: the target the reports named, pre-filled for the reviewer to confirm or change;
	 * null when they named none usable, and the reviewer names it when accepting.
	 */
	| { kind: "allow"; list: AllowListName; value: string | null }
	| { kind: "rule"; template: RuleTemplate; ruleId: string; name: string; expression: string; action: "block" | "alert" }
	| { kind: "mode"; attack: RaspAttackType; from: RaspMode; to: "block" };

export type LearnedSuggestion = {
	fingerprint: string;
	kind: LearningKind;
	/** The queue key the decision is recorded under. */
	app: string;
	attack: RaspAttackType;
	rule: string;
	route: string;
	proposal: LearningProposal;
	evidence: LearningEvidence;
};

/** Custom-rule suggestions per run: a handful, never a flood. */
export const MAX_RULE_SUGGESTIONS = 20;
/** A steady stream: reported on at least one of the last few days. */
export const STEADY_RECENT_DAYS = 2;
/** Methods every route may see (CORS preflight, health checks). */
const ALWAYS_ALLOWED_METHODS = ["HEAD", "OPTIONS"];
/** Attack types a mode suggestion never covers. */
const NO_MODE_SUGGESTION: ReadonlySet<RaspAttackType> = new Set<RaspAttackType>(["custom_rule", "deception", "virtual_patch"]);

/**
 * Which other reports flag a route as under attack for each allow-list: a
 * command allow entry never goes where command injection was reported, a
 * host never where SSRF was, a directory never where path traversal was.
 * Virtual patches and deception hits flag the route for every list.
 */
const FLAG_FAMILIES: Record<AllowListName, { attacks: RaspAttackType[]; vulnRules: string[] }> = {
	commands: { attacks: ["command_injection", "shell_spawn", "code_injection"], vulnRules: ["vuln.cmd_shell", "vuln.cmd_arg", "vuln.code_eval"] },
	outboundHosts: { attacks: ["ssrf"], vulnRules: ["vuln.ssrf_host"] },
	fileRoots: { attacks: ["path_traversal", "file_write"], vulnRules: ["vuln.path_from_input", "vuln.include_from_input"] },
};
const FLAG_ALL: ReadonlySet<RaspAttackType> = new Set<RaspAttackType>(["virtual_patch", "deception"]);
const ALLOW_LISTS: AllowListName[] = ["commands", "outboundHosts", "fileRoots"];

/** FNV-1a, twice with different seeds: a short stable id, not a security boundary. */
function shortHash(text: string, chars = 16): string {
	const run = (seed: number) => {
		let h = seed >>> 0;
		for (let i = 0; i < text.length; i++) {
			h ^= text.charCodeAt(i);
			h = Math.imul(h, 0x01000193) >>> 0;
		}
		return h.toString(16).padStart(8, "0");
	};
	return (run(0x811c9dc5) + run(0x050c5d1f)).slice(0, chars);
}

export const suggestionFingerprint = (...parts: string[]): string => shortHash(JSON.stringify(parts), 16);

/** A string literal of the rule language: quotes and backslashes escaped, nothing below U+0020. */
export function ruleString(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\u0000-\u001f]/g, "")}"`;
}

/** Whether `host` is an address or a name an allow-list must never learn (loopback, metadata). */
function unsuitableHost(host: string): boolean {
	// Any all-numeric name is an address in some spelling (`127.1`, `2130706433`, `0x7f000001`, octal).
	if (/^(?:0x[0-9a-f]*|\d+)(?:\.(?:0x[0-9a-f]*|\d+))*$/.test(host) || host.includes(":")) return true;
	return host === "localhost" || host.endsWith(".localhost") || host === "metadata" || host === "metadata.google.internal";
}

/**
 * A reported target as an entry of the list, or null: shaped like the
 * settings accept it, never masked (`***`), never an address or name an
 * allow-list must not learn.
 */
export function targetEntry(list: AllowListName, target: string): string | null {
	if (!target || target.includes("***")) return null;
	if (list === "commands") return normaliseCommand(target);
	if (list === "fileRoots") return normaliseFileRoot(target);
	const host = normaliseHost(target);
	return host && !unsuitableHost(host) ? host : null;
}

/** Whether an allow-list entry (`host` or `*.suffix`) already covers `host`. */
export function hostAllowed(host: string, entries: string[]): boolean {
	return entries.some((e) => (e.startsWith("*.") ? host.endsWith(e.slice(1)) : e === host));
}

// SHIELD: RASP environment defaults — an app with nothing saved runs the defaults.
const settingsOf = (ctx: LearningContext, app: string): RaspSettings => ctx.settings.get(app) || effectiveRaspSettings(defaultRaspSettings(app), ctx.defaults ?? BUILT_IN_RASP_DEFAULTS);
const sorted = (values: Iterable<string>) => Array.from(new Set(values)).filter(Boolean).sort();
const minIso = (a: string, b: string) => (!a ? b : !b ? a : a < b ? a : b);
const maxIso = (a: string, b: string) => (!a ? b : !b ? a : a > b ? a : b);
const routeKey = (app: string, route: string) => `${app}\u0000${route}`;

/** The custom rule a suggestion would add, checked with the same parser every save uses; null when it does not pass. */
export function learnedRule(app: string, proposal: Extract<LearningProposal, { kind: "rule" }>): RaspCustomRule | null {
	const parsed = parseCustomRule({ id: proposal.ruleId, name: proposal.name, expression: proposal.expression, action: proposal.action, enabled: true, apps: [app] });
	return parsed.ok ? parsed.rule : null;
}

function methodGuardRule(app: string, route: string, normal: string[]): Extract<LearningProposal, { kind: "rule" }> {
	const m = getMessage();
	const allowed = sorted([...normal, ...ALWAYS_ALLOWED_METHODS]);
	const ruleId = `learn-m-${shortHash(JSON.stringify(["method_guard", app, route]), 12)}`;
	const expression = `app.name == ${ruleString(app)} && request.route == ${ruleString(route)} && !(request.method in [${allowed.map(ruleString).join(", ")}])`;
	return { kind: "rule", template: "method_guard", ruleId, name: m.RASP_LEARN_RULE_NAME_METHOD(route, sorted(normal).join(", ")).slice(0, RASP_CUSTOM_RULE_LIMITS.name), expression, action: "block" };
}

/**
 * The suggestions the observations support under these thresholds. Groups
 * with a decision in force are left alone (the queue already has them).
 * Deterministic: the same input gives the same suggestions in the same order.
 */
export function generateSuggestions(obs: LearningObservations, ctx: LearningContext, t: LearningThresholds, now = new Date()): LearnedSuggestion[] {
	const out: LearnedSuggestion[] = [];
	const complete = obs.complete || COMPLETE;
	const events = obs.events.filter((g) => isRaspAttackType(g.attack) && appNameOf(g.app) === g.app);
	const enough = (observations: number, days: number) => observations >= t.minObservations && days >= t.minDistinctDays;

	// Routes another rule flagged as under attack, per allow-list.
	const flagged = new Set<string>();
	const flag = (app: string, route: string, list: AllowListName) => flagged.add(`${routeKey(app, route)}\u0000${list}`);
	for (const g of events) {
		for (const list of ALLOW_LISTS) {
			const own = allowListFor(g.attack, g.rule) === list;
			if (!own && (FLAG_FAMILIES[list].attacks.includes(g.attack) || FLAG_ALL.has(g.attack))) flag(g.app, g.route, list);
		}
	}
	// The attack-presence read, judged the same way: a list's own rule never flags its route.
	for (const f of obs.flags || []) {
		for (const list of ALLOW_LISTS) {
			const own = allowListFor(f.attack, f.rule) === list;
			if (!own && (FLAG_FAMILIES[list].attacks.includes(f.attack) || FLAG_ALL.has(f.attack))) flag(f.app, f.route, list);
		}
	}
	const ssrfApps = new Set<string>([
		...events.filter((g) => g.attack === "ssrf").map((g) => g.app),
		...(obs.flags || []).filter((f) => f.attack === "ssrf").map((f) => f.app),
		...obs.vulns.filter((v) => v.rule === "vuln.ssrf_host").map((v) => v.app),
	]);
	for (const v of obs.vulns) {
		for (const list of ALLOW_LISTS) if (FLAG_FAMILIES[list].vulnRules.includes(v.rule)) flag(v.app, v.route, list);
	}
	const isFlagged = (app: string, route: string, list: AllowListName) => flagged.has(`${routeKey(app, route)}\u0000${list}`);

	// ---- allow ----
	const allowAttacks = new Set<string>();
	// Fail closed: without whole attack-presence and IAST reads, a flagged route could look clean.
	const canAllow = complete.flags && complete.vulns;
	for (const g of canAllow ? events : []) {
		const list = allowListFor(g.attack, g.rule);
		if (!list) continue;
		if (ctx.activeKeys.has(queueKeyString(g))) continue;
		if (!enough(g.events, g.days)) continue;
		if (isFlagged(g.app, g.route, list)) continue;
		// SHIELD: RASP allow-list targets — pre-filled from what the rule's own reports named, only on a
		// route nothing flagged, and never a host for an app with any SSRF report (a host the app calls
		// may be one an attacker made it call). The reviewer still confirms it; nothing is applied here.
		const named = list === "outboundHosts" && ssrfApps.has(g.app) ? [] : g.targets || [];
		const targets = Array.from(new Set(named.map((t) => targetEntry(list, t)).filter((t): t is string => !!t))).slice(0, 5);
		const value: string | null = targets[0] ?? null;
		let candidates: LearningEvidence["candidates"];
		if (list === "outboundHosts" && !ssrfApps.has(g.app)) {
			const allowed = settingsOf(ctx, g.app).allow.outboundHosts;
			candidates = obs.hosts
				.filter((h) => h.app === g.app && enough(h.calls, h.days))
				.map((h) => ({ ...h, host: normaliseHost(h.host) || "" }))
				.filter((h) => h.host && !unsuitableHost(h.host) && !hostAllowed(h.host, allowed))
				.sort((a, b) => b.calls - a.calls || a.host.localeCompare(b.host))
				.slice(0, 5)
				.map((h) => ({ host: h.host, calls: h.calls, days: h.days }));
		}
		allowAttacks.add(`${g.app}\u0000${g.attack}`);
		out.push({
			fingerprint: suggestionFingerprint("allow", g.app, g.rule, g.route),
			kind: "allow",
			app: g.app,
			attack: g.attack,
			rule: g.rule,
			route: g.route,
			proposal: { kind: "allow", list, value },
			evidence: {
				observations: g.events,
				distinctDays: g.days,
				firstSeen: g.firstSeen,
				lastSeen: g.lastSeen,
				exampleRoute: g.route,
				windowDays: t.windowDays,
				methods: sorted(g.methods),
				sinks: sorted(g.sinks),
				blocked: g.blocked,
				...(candidates && candidates.length ? { candidates } : {}),
				...(targets.length ? { targets } : {}),
			},
		});
	}

	// ---- mode ----
	const byAttack = new Map<string, EventGroup[]>();
	for (const g of events) {
		const key = `${g.app}\u0000${g.attack}`;
		byAttack.set(key, [...(byAttack.get(key) || []), g]);
	}
	const steadyDays = Math.max(t.minDistinctDays, Math.ceil(t.windowDays / 2));
	const recent = new Date(now.getTime() - STEADY_RECENT_DAYS * 86_400_000).toISOString();
	for (const [key, groups] of Array.from(byAttack.entries()).sort(([a], [b]) => a.localeCompare(b))) {
		const { app, attack } = groups[0];
		if (NEVER_BLOCKS.has(attack) || NO_MODE_SUGGESTION.has(attack)) continue;
		const mode = effectiveMode(settingsOf(ctx, app), attack);
		if (mode !== "monitor") continue;
		if (allowAttacks.has(key)) continue;
		const falsePositives = ctx.falsePositives.filter((f) => f.app === app && f.attack === attack).length;
		if (falsePositives > 0) continue;
		const monitored = groups.reduce((sum, g) => sum + Math.max(0, g.events - g.blocked), 0);
		// Monitored days only (a day that only blocked is no evidence for blocking). Days per group are
		// a lower bound of the days across groups: conservative.
		const days = Math.max(...groups.map((g) => g.monitoredDays ?? g.days));
		const lastSeen = groups.reduce((last, g) => maxIso(last, g.monitoredLastSeen ?? g.lastSeen), "");
		if (monitored < t.minObservations * 3 || days < steadyDays || !lastSeen || lastSeen < recent) continue;
		const open = groups.filter((g) => !ctx.activeKeys.has(queueKeyString(g))).sort((a, b) => b.events - a.events || a.rule.localeCompare(b.rule) || a.route.localeCompare(b.route));
		if (!open.length) continue;
		const top = open[0];
		out.push({
			fingerprint: suggestionFingerprint("mode", app, attack),
			kind: "mode",
			app,
			attack,
			rule: top.rule,
			route: top.route,
			proposal: { kind: "mode", attack, from: mode, to: "block" },
			evidence: {
				observations: monitored,
				distinctDays: days,
				firstSeen: groups.reduce((first, g) => minIso(first, g.firstSeen), ""),
				lastSeen,
				exampleRoute: top.route,
				windowDays: t.windowDays,
				falsePositives: 0,
				routes: new Set(groups.map((g) => g.route)).size,
			},
		});
	}

	// ---- rule ----
	// Fail closed: a truncated traffic read could hide a method the route legitimately serves.
	if (ctx.customRules.length < RASP_CUSTOM_RULE_LIMITS.rules && complete.routes) {
		const rules: LearnedSuggestion[] = [];
		const takenIds = new Set(ctx.customRules.map((r) => r.id));
		const takenExpressions = new Set(ctx.customRules.map((r) => r.expression));
		const traffic = new Map<string, { app: string; route: string; methods: Map<string, number>; requests: number; days: number }>();
		for (const r of obs.routes) {
			if (!appNameOf(r.app) || !r.route || !isRaspRouteTemplate(r.route)) continue;
			const key = routeKey(r.app, r.route);
			const entry = traffic.get(key) || { app: r.app, route: r.route, methods: new Map(), requests: 0, days: 0 };
			const method = (r.method || "").toUpperCase();
			if (/^[A-Z]{3,10}$/.test(method)) entry.methods.set(method, (entry.methods.get(method) || 0) + r.requests);
			entry.requests += r.requests;
			entry.days = Math.max(entry.days, r.days);
			traffic.set(key, entry);
		}
		const reported = new Map<string, EventGroup[]>();
		for (const g of events) if (g.route) reported.set(routeKey(g.app, g.route), [...(reported.get(routeKey(g.app, g.route)) || []), g]);

		const push = (s: LearnedSuggestion) => {
			if (s.proposal.kind !== "rule") return;
			if (takenIds.has(s.proposal.ruleId) || takenExpressions.has(s.proposal.expression)) return;
			if (ctx.activeKeys.has(queueKeyString(s))) return;
			if (!learnedRule(s.app, s.proposal)) return;
			takenIds.add(s.proposal.ruleId);
			rules.push(s);
		};

		// Method guard: attacks came in with a method the route never serves in normal traffic.
		for (const entry of Array.from(traffic.values()).sort((a, b) => b.requests - a.requests || a.route.localeCompare(b.route))) {
			if (!enough(entry.requests, entry.days)) continue;
			const groups = reported.get(routeKey(entry.app, entry.route));
			if (!groups) continue;
			const normal = sorted(entry.methods.keys());
			if (!normal.length) continue;
			const unseen = sorted(groups.flatMap((g) => g.methods).map((x) => x.toUpperCase())).filter((x) => !normal.includes(x) && !ALWAYS_ALLOWED_METHODS.includes(x));
			if (!unseen.length) continue;
			const proposal = methodGuardRule(entry.app, entry.route, normal);
			push({
				fingerprint: suggestionFingerprint("rule", "method_guard", entry.app, entry.route, proposal.expression),
				kind: "rule",
				app: entry.app,
				attack: "custom_rule",
				rule: `${RASP_CUSTOM_RULE_PREFIX}${proposal.ruleId}`,
				route: entry.route,
				proposal,
				evidence: {
					observations: groups.reduce((sum, g) => sum + g.events, 0),
					distinctDays: entry.days,
					firstSeen: groups.reduce((first, g) => minIso(first, g.firstSeen), ""),
					lastSeen: groups.reduce((last, g) => maxIso(last, g.lastSeen), ""),
					exampleRoute: entry.route,
					windowDays: t.windowDays,
					methods: unseen,
					normalRequests: entry.requests,
					normalMethods: normal,
				},
			});
		}

		const room = Math.min(MAX_RULE_SUGGESTIONS, RASP_CUSTOM_RULE_LIMITS.rules - ctx.customRules.length);
		out.push(...rules.slice(0, Math.max(0, room)));
	}
	return out;
}

// ---- Dismissal memory -----------------------------------------------------------

/**
 * Whether the evidence changed enough to suggest a dismissed (or undone)
 * suggestion again: at least twice the reports and `minObservations` more,
 * or `minDistinctDays` more distinct days.
 */
export function materiallyChanged(before: Pick<LearningEvidence, "observations" | "distinctDays">, after: Pick<LearningEvidence, "observations" | "distinctDays">, t: LearningThresholds): boolean {
	const more = after.observations >= Math.max(before.observations * 2, before.observations + t.minObservations);
	return more || after.distinctDays >= before.distinctDays + t.minDistinctDays;
}

export type StoredSuggestionState = {
	id: string;
	fingerprint: string;
	status: LearningStatus;
	/** The evidence when it was dismissed or accepted. */
	decisionEvidence: LearningEvidence | null;
	/** Accepted, and its queue decision is still in force. */
	decisionActive: boolean;
};

export type ReconcilePlan = {
	create: LearnedSuggestion[];
	/** Open ones refreshed, and dismissed or undone ones suggested again. */
	update: { id: string; suggestion: LearnedSuggestion; reopen: boolean }[];
	/** Open ones the evidence no longer supports. */
	remove: string[];
};

/** What a run writes: new suggestions, refreshed ones, and open ones that went away. Dismissed ones stay dismissed unless the evidence changed materially. */
export function reconcileSuggestions(existing: StoredSuggestionState[], generated: LearnedSuggestion[], t: LearningThresholds): ReconcilePlan {
	const byFingerprint = new Map(existing.map((e) => [e.fingerprint, e]));
	const plan: ReconcilePlan = { create: [], update: [], remove: [] };
	const seen = new Set<string>();
	for (const s of generated) {
		if (seen.has(s.fingerprint)) continue;
		seen.add(s.fingerprint);
		const e = byFingerprint.get(s.fingerprint);
		if (!e) plan.create.push(s);
		else if (e.status === "open") plan.update.push({ id: e.id, suggestion: s, reopen: false });
		else if (e.status === "accepted" && e.decisionActive) continue;
		else if (!e.decisionEvidence || materiallyChanged(e.decisionEvidence, s.evidence, t)) plan.update.push({ id: e.id, suggestion: s, reopen: true });
	}
	for (const e of existing) if (e.status === "open" && !seen.has(e.fingerprint)) plan.remove.push(e.id);
	return plan;
}

// ---- Stored rows --------------------------------------------------------------

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined);

/** Stored evidence re-checked: only numbers, dates, routes, methods, sinks and hosts come back. */
export function storedEvidence(raw: unknown): LearningEvidence {
	const e = obj(raw) || {};
	const out: LearningEvidence = {
		observations: num(e.observations),
		distinctDays: num(e.distinctDays),
		firstSeen: str(e.firstSeen),
		lastSeen: str(e.lastSeen),
		exampleRoute: str(e.exampleRoute),
		windowDays: num(e.windowDays),
	};
	for (const k of ["methods", "sinks", "normalMethods", "targets"] as const) {
		const v = strs(e[k]);
		if (v) out[k] = v;
	}
	for (const k of ["blocked", "falsePositives", "normalRequests", "routes"] as const) if (typeof e[k] === "number") out[k] = num(e[k]);
	if (Array.isArray(e.candidates)) {
		out.candidates = e.candidates
			.map(obj)
			.filter((c): c is Record<string, unknown> => !!c && typeof c.host === "string")
			.map((c) => ({ host: str(c.host), calls: num(c.calls), days: num(c.days) }));
	}
	return out;
}

/** A stored proposal re-checked; null when it is not one this version understands. */
export function storedProposal(raw: unknown): LearningProposal | null {
	const p = obj(raw);
	if (!p) return null;
	if (p.kind === "allow" && (p.list === "commands" || p.list === "outboundHosts" || p.list === "fileRoots")) {
		return { kind: "allow", list: p.list, value: typeof p.value === "string" && p.value ? p.value : null };
	}
	if (p.kind === "rule" && p.template === "method_guard" && (p.action === "block" || p.action === "alert")) {
		if (typeof p.ruleId !== "string" || typeof p.name !== "string" || typeof p.expression !== "string") return null;
		return { kind: "rule", template: p.template, ruleId: p.ruleId, name: p.name, expression: p.expression, action: p.action };
	}
	if (p.kind === "mode" && isRaspAttackType(p.attack) && p.to === "block" && (p.from === "off" || p.from === "monitor" || p.from === "block")) {
		return { kind: "mode", attack: p.attack, from: p.from, to: "block" };
	}
	return null;
}

/** A suggestion as the queue shows it. Never an input value. */
export type LearningSuggestionView = {
	id: string;
	kind: LearningKind;
	app: string;
	attack: string;
	rule: string;
	route: string;
	proposal: LearningProposal;
	evidence: LearningEvidence;
	createdAt: string;
	updatedAt: string;
};

export type LearningResponse = {
	suggestions: LearningSuggestionView[];
	thresholds: LearningThresholds;
	lastRunAt: string | null;
	canManage: boolean;
};

// ---- Queries ------------------------------------------------------------------

/** Rows each observation query reads per run. */
export const LEARNING_QUERY_LIMIT = 2000;
/** Rows the safety reads (attack presence, IAST) take; one more than this means truncated. */
export const LEARNING_FLAG_LIMIT = 20_000;
/** The attack types whose presence on a route rules out an allow entry. */
export const FLAG_ATTACKS: RaspAttackType[] = Array.from(new Set([...Object.values(FLAG_FAMILIES).flatMap((f) => f.attacks), ...FLAG_ALL]));

/**
 * RASP events of the window, by app, attack type, rule and route: counts,
 * blocked counts, distinct days, first and last seen, methods, sinks and
 * the most frequent reported targets (masked destinations). Never the snippet. Carries the tenant's predicate.
 */
export function learningEventsQuery(tenantId: string, window: Window): string {
	const t = tenantPredicate(tenantId);
	return `SELECT app, attack, rule, route, sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked,
		uniqExact(toDate(occurred_at)) AS days, uniqExactIf(toDate(occurred_at), decision = 'monitored') AS monitored_days,
		toString(min(occurred_at)) AS first_seen, toString(max(occurred_at)) AS last_seen, toString(maxIf(occurred_at, decision = 'monitored')) AS monitored_last_seen,
		groupUniqArray(8)(method) AS methods, groupUniqArray(8)(sink) AS sinks, topKIf(5)(target, target != '') AS targets
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
		GROUP BY app, attack, rule, route ORDER BY events DESC, app, attack, rule, route LIMIT ${LEARNING_QUERY_LIMIT + 1}`;
}

/**
 * Attack presence: every app, route and attack type that rules out an allow
 * entry, read apart from the ranked groups so a rare attack is never lost
 * behind busy ones. One row past the limit means truncated (fail closed).
 */
export function learningFlagsQuery(tenantId: string, window: Window): string {
	const t = tenantPredicate(tenantId);
	return `SELECT app, route, attack, rule FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)} AND attack IN (${FLAG_ATTACKS.map((a) => `'${a}'`).join(", ")})
		GROUP BY app, route, attack, rule ORDER BY app, route, attack, rule LIMIT ${LEARNING_FLAG_LIMIT + 1}`;
}

/** IAST findings of the window, by app, route, rule and sink. Never an input value. Carries the tenant's predicate. */
export function learningVulnsQuery(tenantId: string, window: Window): string {
	const t = tenantPredicate(tenantId);
	return `SELECT app, route, rule, any(sink) AS sink, sum(count) AS count
		FROM ${COLLECTOR_TABLES.raspVulnerabilities} FINAL
		WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
		GROUP BY app, route, rule ORDER BY app, route, rule LIMIT ${LEARNING_FLAG_LIMIT + 1}`;
}

const TABLE_REF = /^(?:`?[A-Za-z0-9_]+`?\.)?`?[A-Za-z0-9_]+`?$/;
const assertTable = (table: string) => {
	if (!TABLE_REF.test(table)) throw new Error("Refusing an unexpected traces table reference.");
	return table;
};
const SPAN_WINDOW = "Timestamp >= parseDateTime64BestEffort({start:String}, 9) AND Timestamp < parseDateTime64BestEffort({end:String}, 9)";
const attr = (key: string) => `SpanAttributes['${key}']`;

/**
 * Normal traffic: the app's server spans by route and method. The table is
 * the tenant's own (the database is the boundary); the window and apps are
 * bound parameters.
 */
export function learningRoutesQuery(table: string): string {
	const method = `upper(if(notEmpty(${attr("http.request.method")}), ${attr("http.request.method")}, ${attr("http.method")}))`;
	return `SELECT ServiceName AS app, ${attr("http.route")} AS route, ${method} AS method, count() AS requests, uniqExact(toDate(Timestamp)) AS days
		FROM ${assertTable(table)}
		WHERE ${SPAN_WINDOW} AND SpanKind IN ('SPAN_KIND_SERVER', 'Server') AND notEmpty(${attr("http.route")}) AND ServiceName IN {apps:Array(String)}
		GROUP BY app, route, method ORDER BY requests DESC LIMIT ${LEARNING_QUERY_LIMIT + 1}`;
}

/** The hosts the app calls: its client spans by destination host. Bound window and apps. */
export function learningHostsQuery(table: string): string {
	const host = `lower(multiIf(notEmpty(${attr("server.address")}), ${attr("server.address")}, notEmpty(${attr("net.peer.name")}), ${attr("net.peer.name")}, domain(${attr("url.full")})))`;
	return `SELECT ServiceName AS app, ${host} AS host, count() AS calls, uniqExact(toDate(Timestamp)) AS days
		FROM ${assertTable(table)}
		WHERE ${SPAN_WINDOW} AND SpanKind IN ('SPAN_KIND_CLIENT', 'Client') AND ServiceName IN {apps:Array(String)}
		GROUP BY app, host HAVING host != '' ORDER BY calls DESC LIMIT ${LEARNING_QUERY_LIMIT}`;
}
