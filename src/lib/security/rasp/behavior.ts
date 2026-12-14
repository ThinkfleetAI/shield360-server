// SHIELD: behavior profiles — the SDKs learn what each app normally does at
// its sinks (processes started, file path templates, outbound hosts, SQL
// statement shapes, deserialized types, runtime-loaded modules) and flag or
// block anything never seen (sdk/rasp/README.md "Behavior profiles"). This is
// the shared, client-safe part: categories, modes, limits, what a shape may
// be, the known-bad shapes that are never learned, the app's state, the
// signed config's `behavior` field and the learning plan. The store
// (behavior-store.ts) reads and writes; nothing here touches a database.
//
// A shape is computed and masked by the SDK (digits and ids become `*`, IPs
// networks, SQL `VERB:hash16`). It is checked again here and nothing else is
// ever kept: no argument, path value, query or payload.

export const BEHAVIOR_CATEGORIES = ["process", "file", "outbound", "sql", "deser", "module"] as const;
export type BehaviorCategory = (typeof BEHAVIOR_CATEGORIES)[number];
export const isBehaviorCategory = (v: unknown): v is BehaviorCategory => typeof v === "string" && (BEHAVIOR_CATEGORIES as readonly string[]).includes(v);

/** The categories block mode may block; SQL shapes are only ever reported. */
export const BEHAVIOR_BLOCKABLE = ["process", "file", "outbound", "deser", "module"] as const;
export type BehaviorBlockable = (typeof BEHAVIOR_BLOCKABLE)[number];
export const isBehaviorBlockable = (v: unknown): v is BehaviorBlockable => typeof v === "string" && (BEHAVIOR_BLOCKABLE as readonly string[]).includes(v);

/** What the signed config's `behavior.mode` may be. */
export const BEHAVIOR_SIGNED_MODES = ["off", "learn", "monitor", "block"] as const;
export type BehaviorSignedMode = (typeof BEHAVIOR_SIGNED_MODES)[number];

/** What an admin picks: off, or what the app does once its profile is learned. Learning is a phase, not a mode. */
export const BEHAVIOR_MODES = ["off", "monitor", "block"] as const;
export type BehaviorMode = (typeof BEHAVIOR_MODES)[number];
export const isBehaviorMode = (v: unknown): v is BehaviorMode => typeof v === "string" && (BEHAVIOR_MODES as readonly string[]).includes(v);

/** The whole app (no route), in the profile's route keys. */
export const BEHAVIOR_WHOLE_APP = "*";
/** Work outside a request (start-up, jobs), in the profile's route keys. */
export const BEHAVIOR_OUTSIDE_REQUESTS = "-";

export const BEHAVIOR_LIMITS = {
	shapeLength: 200,
	observationsPerRequest: 500,
	bodyBytes: 64 * 1024,
	/** Shapes in the signed config, profile and deny together. */
	signedShapes: 5000,
	/** Distinct observed shapes kept per app; past it new shapes are dropped and counted. */
	observationsPerApp: 20_000,
	maxCount: 2_000_000_000,
	version: 64,
	environment: 64,
	learningDays: { min: 1, max: 90, default: 14 },
	relearnDays: { min: 1, max: 30, default: 3 },
	/** Observations not seen for this long are forgotten by the scheduled job. */
	observationTtlDays: 90,
} as const;

const DAY_MS = 86_400_000;

// ---- Shapes ---------------------------------------------------------------------

// A route template as RASP events carry it (events.ts ROUTE, kept here so events.ts can import this file).
const ROUTE = /^\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x5b\x5d-\x7e]*$/;
const ROUTE_MAX = 256;
const isRouteTemplate = (v: string) => v.length <= ROUTE_MAX && ROUTE.test(v);

// Printable ASCII, single spaces inside, nothing at either end that is a space.
const PRINTABLE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
const DOUBLE_SPACE = / {2}/;
/** SQL shapes are a verb and a 16-hex-digit hash: never the statement. */
const SQL_SHAPE = /^[A-Za-z_]{1,32}:[0-9A-Fa-f]{16}$/;
/** A hand-written SQL prefix: the verb, optionally part of the hash, then `*`. */
const SQL_PREFIX = /^[A-Za-z_]{1,32}(?::[0-9A-Fa-f]{0,15})?\*$/;

/**
 * Whether a value is a shape of the category as the SDK sends it. `prefix`
 * allows the hand-written form that ends in `*` for SQL (other categories'
 * shapes may already hold `*`, where the SDK masked a part).
 */
export function isBehaviorShape(category: BehaviorCategory, shape: unknown, options: { prefix?: boolean } = {}): shape is string {
	if (typeof shape !== "string" || !shape || shape.length > BEHAVIOR_LIMITS.shapeLength) return false;
	if (!PRINTABLE.test(shape) || DOUBLE_SPACE.test(shape)) return false;
	if (category === "sql") return SQL_SHAPE.test(shape) || (!!options.prefix && SQL_PREFIX.test(shape));
	return true;
}

/**
 * A route key as stored: `*` (the whole app), `-` (work outside a request;
 * also what an empty route means) or a route template.
 */
export function behaviorRouteOf(raw: unknown): string | null {
	if (raw === undefined || raw === null || raw === "") return BEHAVIOR_OUTSIDE_REQUESTS;
	if (typeof raw !== "string") return null;
	const route = raw.trim();
	if (!route) return BEHAVIOR_OUTSIDE_REQUESTS;
	if (route === BEHAVIOR_WHOLE_APP || route === BEHAVIOR_OUTSIDE_REQUESTS) return route;
	return isRouteTemplate(route) ? route : null;
}

/** Whether a shape is a prefix match in the SDK (it ends in `*`: written so, or a templated last segment without an extension). */
export const isPrefixShape = (shape: string): boolean => shape.endsWith("*");

/** Whether a stored shape matches an observed one: equal, or a prefix when it ends in `*`. */
export function behaviorShapeMatches(pattern: string, shape: string): boolean {
	if (pattern === shape) return true;
	return pattern.endsWith("*") && shape.startsWith(pattern.slice(0, -1));
}

// ---- Known-bad shapes -----------------------------------------------------------

/** Why a shape is always suspicious for a web app (never learned, always reviewed). */
export type BehaviorKnownBad = "shell" | "network_tool" | "script_write" | "metadata";

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "csh", "tcsh", "ash", "fish", "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "bash.exe", "sh.exe"]);
const NETWORK_TOOLS = new Set(["curl", "curl.exe", "wget", "wget.exe", "nc", "nc.exe", "ncat", "ncat.exe", "netcat", "nc.openbsd", "nc.traditional", "socat", "telnet"]);
const SCRIPT_OR_EXECUTABLE = /\.(?:php\d?|phtml|phar|pht|phps|jsp|jspx|jspf|asp|aspx|ashx|asmx|ascx|cer|cgi|pl|py|rb|sh|bash|ps1|bat|cmd|vbs|exe|dll|so|war|jar|htaccess|shtml)\*?$/i;
const WEB_ROOT = /(?:^|[\\/])(?:www|wwwroot|htdocs|html|public|public_html|static|webapps|webroot|web|uploads?|assets|media|cgi-bin)(?:[\\/]|$)/i;
/** A file shape the SDK prefixed with a read-only operation. */
const READ_OP = /^(?:read|open|list|stat|exists|r):/i;
const OP_PREFIX = /^[a-z_]{1,16}:(?=[\\/.~A-Za-z])/i;
const METADATA = /(?:^|[^0-9])169\.254\.169\.|fd00:ec2::254|metadata\.google\.internal|metadata\.azure\.com|100\.100\.100\.200/i;

/** The program a process shape starts: its first word, without a directory, lower case. */
export function processNameOf(shape: string): string {
	const first = shape.trim().split(/\s+/)[0] || "";
	const base = first.split(/[\\/]/).pop() || "";
	return base.replace(/^["']|["']$/g, "").toLowerCase();
}

/** Why a shape is known-bad for a web app, or null. Known-bad shapes are never learned into a profile. */
export function knownBadReason(category: BehaviorCategory, shape: string): BehaviorKnownBad | null {
	if (category === "process") {
		const name = processNameOf(shape);
		if (SHELLS.has(name)) return "shell";
		if (NETWORK_TOOLS.has(name)) return "network_tool";
		return null;
	}
	if (category === "file") {
		if (READ_OP.test(shape)) return null;
		const path = shape.replace(OP_PREFIX, "");
		const last = path.split(/[\\/]/).pop() || "";
		return SCRIPT_OR_EXECUTABLE.test(last) && WEB_ROOT.test(path) ? "script_write" : null;
	}
	if (category === "outbound") return METADATA.test(shape) ? "metadata" : null;
	return null;
}

// ---- Settings and state -----------------------------------------------------------

/** One app's behavior profile settings and where it is in learning. */
export type BehaviorState = {
	app: string;
	mode: BehaviorMode;
	learningDays: number;
	relearnDays: number;
	blockCategories: BehaviorBlockable[];
	learningStartedAt: Date | null;
	learningUntil: Date | null;
	profileBuiltAt: Date | null;
	profileVersion: number;
	appVersion: string;
	relearnVersion: string;
	relearnStartedAt: Date | null;
	relearnUntil: Date | null;
	droppedShapes: number;
};

export function defaultBehaviorState(app: string): BehaviorState {
	return {
		app,
		mode: "off",
		learningDays: BEHAVIOR_LIMITS.learningDays.default,
		relearnDays: BEHAVIOR_LIMITS.relearnDays.default,
		blockCategories: [],
		learningStartedAt: null,
		learningUntil: null,
		profileBuiltAt: null,
		profileVersion: 0,
		appVersion: "",
		relearnVersion: "",
		relearnStartedAt: null,
		relearnUntil: null,
		droppedShapes: 0,
	};
}

export type BehaviorPhase =
	| { phase: "off" }
	| { phase: "learning"; day: number; days: number }
	| { phase: "relearning"; version: string; day: number; days: number }
	| { phase: "enforcing"; mode: "monitor" | "block" };

const dayOf = (start: Date | null, days: number, now: Date) => (start ? Math.min(days, Math.max(1, Math.floor((now.getTime() - start.getTime()) / DAY_MS) + 1)) : 1);

/** Where the app is: off, learning (day N of M), relearning after a new version, or enforcing. */
export function behaviorPhase(state: BehaviorState, now = new Date()): BehaviorPhase {
	if (state.mode === "off") return { phase: "off" };
	// Learning lasts until the scheduled job has built the profile, even a little past the window.
	if (!state.profileBuiltAt) return { phase: "learning", day: dayOf(state.learningStartedAt, state.learningDays, now), days: state.learningDays };
	if (state.relearnUntil && state.relearnUntil.getTime() > now.getTime()) {
		return { phase: "relearning", version: state.relearnVersion, day: dayOf(state.relearnStartedAt, state.relearnDays, now), days: state.relearnDays };
	}
	return { phase: "enforcing", mode: state.mode };
}

/**
 * The mode the SDK is sent. While learning: learn (report only). While a new
 * version relearns: monitor at most, so the new version's new behavior is
 * reported and never blocked (deny shapes still are). Otherwise the admin's mode.
 */
export function signedBehaviorMode(state: BehaviorState, now = new Date()): BehaviorSignedMode {
	const p = behaviorPhase(state, now);
	if (p.phase === "off") return "off";
	if (p.phase === "learning") return "learn";
	if (p.phase === "relearning") return "monitor";
	return p.mode;
}

/** An entry as the signed config reads it. */
export type BehaviorEntryStatus = "allowed" | "denied" | "review";
export const BEHAVIOR_ENTRY_STATUSES: readonly BehaviorEntryStatus[] = ["allowed", "denied", "review"];
/** How an entry got where it is. */
export type BehaviorEntrySource = "learned" | "relearned" | "approved" | "manual" | "denied" | "known_bad";
export const BEHAVIOR_ENTRY_SOURCES: readonly BehaviorEntrySource[] = ["learned", "relearned", "approved", "manual", "denied", "known_bad"];

export type BehaviorKey = { route: string; category: BehaviorCategory; shape: string };
export const behaviorKeyString = (k: { route: string; category: string; shape: string }) => JSON.stringify([k.route, k.category, k.shape]);

/** The signed config's `behavior` field (sdk/rasp/README.md "Behavior profiles"). */
export type SignedBehavior = {
	mode: BehaviorSignedMode;
	block_categories: BehaviorBlockable[];
	profile: Record<string, Partial<Record<BehaviorCategory, string[]>>>;
	deny: Partial<Record<BehaviorCategory, string[]>>;
	profile_version: string;
};

/**
 * The `behavior` field for one app, or null when it is off (the field is then
 * left out, so other apps' config versions do not change). Deny shapes come
 * first and are never cut; profile shapes fill the rest of the 5000. Shapes
 * are sorted so an unchanged profile signs the same version.
 */
export function signedBehavior(state: BehaviorState, entries: { route: string; category: string; shape: string; status: string }[], now = new Date()): SignedBehavior | null {
	const mode = signedBehaviorMode(state, now);
	if (mode === "off") return null;
	const deny: Partial<Record<BehaviorCategory, string[]>> = {};
	const profile: Record<string, Partial<Record<BehaviorCategory, string[]>>> = {};
	const sorted = entries
		.filter((e) => isBehaviorCategory(e.category) && (e.status === "allowed" || e.status === "denied"))
		.sort((a, b) => (a.status === b.status ? 0 : a.status === "denied" ? -1 : 1) || a.category.localeCompare(b.category) || a.route.localeCompare(b.route) || a.shape.localeCompare(b.shape));
	let used = 0;
	const seenDeny = new Set<string>();
	for (const e of sorted) {
		if (used >= BEHAVIOR_LIMITS.signedShapes) break;
		const category = e.category as BehaviorCategory;
		if (e.status === "denied") {
			if (category === "sql" || seenDeny.has(`${category}\u0000${e.shape}`)) continue;
			seenDeny.add(`${category}\u0000${e.shape}`);
			(deny[category] ||= []).push(e.shape);
		} else {
			const route = (profile[e.route] ||= {});
			(route[category] ||= []).push(e.shape);
		}
		used++;
	}
	return {
		mode,
		block_categories: BEHAVIOR_BLOCKABLE.filter((c) => state.blockCategories.includes(c)),
		profile,
		deny,
		profile_version: String(state.profileVersion),
	};
}

// ---- The learning plan ------------------------------------------------------------

export type BehaviorObservationRow = BehaviorKey & { count: number; firstSeen: Date; lastSeen: Date; firstVersion: string };
export type PlannedEntry = BehaviorKey & { status: BehaviorEntryStatus; source: BehaviorEntrySource; sourceVersion: string };

export type BehaviorPlan =
	| { kind: "none" }
	/** The window ended with nothing reported: learning goes on a day at a time until the app reports. */
	| { kind: "extend"; learningUntil: Date }
	| { kind: "learn" | "relearn"; version: string; entries: PlannedEntry[]; truncated: number };

/**
 * What the scheduled job does for one app now. After the learning window,
 * every observed shape without an entry becomes a learned one; after a new
 * version's short relearn, the shapes first seen since it began. Known-bad
 * shapes go to review, never into the profile. Learned shapes stop at the
 * signed-config limit (`truncated` counts the rest).
 */
export function planBehaviorLearning(
	state: BehaviorState,
	observations: BehaviorObservationRow[],
	entryKeys: Set<string>,
	signedInUse: number,
	now = new Date()
): BehaviorPlan {
	if (state.mode === "off") return { kind: "none" };
	const learningDone = !state.profileBuiltAt && !!state.learningUntil && state.learningUntil.getTime() <= now.getTime();
	const relearnDone = !!state.profileBuiltAt && !!state.relearnUntil && state.relearnUntil.getTime() <= now.getTime();
	if (!learningDone && !relearnDone) return { kind: "none" };
	if (learningDone && observations.length === 0) return { kind: "extend", learningUntil: new Date(now.getTime() + DAY_MS) };
	const since = relearnDone ? state.relearnStartedAt : null;
	const candidates = observations
		.filter((o) => !entryKeys.has(behaviorKeyString(o)))
		.filter((o) => !since || o.firstSeen.getTime() >= since.getTime())
		.sort((a, b) => b.count - a.count || a.category.localeCompare(b.category) || a.route.localeCompare(b.route) || a.shape.localeCompare(b.shape));
	const entries: PlannedEntry[] = [];
	let room = Math.max(0, BEHAVIOR_LIMITS.signedShapes - signedInUse);
	let truncated = 0;
	const source: BehaviorEntrySource = relearnDone ? "relearned" : "learned";
	const version = relearnDone ? state.relearnVersion : state.appVersion;
	for (const o of candidates) {
		const key = { route: o.route, category: o.category, shape: o.shape };
		if (knownBadReason(o.category, o.shape)) {
			entries.push({ ...key, status: "review", source: "known_bad", sourceVersion: version });
			continue;
		}
		if (room <= 0) {
			truncated++;
			continue;
		}
		room--;
		entries.push({ ...key, status: "allowed", source, sourceVersion: relearnDone ? version : "" });
	}
	return { kind: relearnDone ? "relearn" : "learn", version, entries, truncated };
}

/**
 * Whether a report's app version (`app_version`, never the SDK version)
 * starts a relearn: the app has a profile, it is on, and the version is new
 * (the first version ever reported only records it; none never starts one).
 */
export function startsRelearn(state: BehaviorState, version: string): boolean {
	return state.mode !== "off" && !!state.profileBuiltAt && !!version && !!state.appVersion && version !== state.appVersion;
}

// ---- Admin decisions --------------------------------------------------------------

export const BEHAVIOR_OPS = ["start", "settings", "reset", "approve", "deny", "remove", "manual"] as const;
export type BehaviorOp = (typeof BEHAVIOR_OPS)[number];

export type BehaviorSettingsInput = { mode: BehaviorMode; learningDays: number; relearnDays: number; blockCategories: BehaviorBlockable[] };

export type BehaviorDecisionInput =
	| { op: "start"; app: string; note: string; settings: BehaviorSettingsInput | null }
	| { op: "settings"; app: string; note: string; settings: BehaviorSettingsInput }
	| { op: "reset"; app: string; note: string }
	| { op: "approve" | "deny"; app: string; note: string; key: BehaviorKey }
	| { op: "manual"; app: string; note: string; key: BehaviorKey; list: "profile" | "deny" }
	| { op: "remove"; app: string; note: string; entryId: string };

export type BehaviorParseError = "malformed" | "app" | "op" | "note" | "mode" | "learning_days" | "relearn_days" | "block_categories" | "route" | "category" | "shape" | "sql_never_blocks" | "list" | "entry";

export const BEHAVIOR_NOTE_MAX = 500;
const ENTRY_ID = /^[a-z0-9]{20,40}$/i;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const wholeIn = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** The settings a request asks for, checked. */
export function parseBehaviorSettings(raw: unknown): { ok: true; settings: BehaviorSettingsInput } | { ok: false; error: BehaviorParseError } {
	const b = obj(raw);
	if (!b) return { ok: false, error: "malformed" };
	if (!isBehaviorMode(b.mode)) return { ok: false, error: "mode" };
	const learningDays = b.learningDays ?? BEHAVIOR_LIMITS.learningDays.default;
	if (!wholeIn(learningDays, BEHAVIOR_LIMITS.learningDays.min, BEHAVIOR_LIMITS.learningDays.max)) return { ok: false, error: "learning_days" };
	const relearnDays = b.relearnDays ?? BEHAVIOR_LIMITS.relearnDays.default;
	if (!wholeIn(relearnDays, BEHAVIOR_LIMITS.relearnDays.min, BEHAVIOR_LIMITS.relearnDays.max)) return { ok: false, error: "relearn_days" };
	const rawCategories = b.blockCategories ?? [];
	if (!Array.isArray(rawCategories)) return { ok: false, error: "block_categories" };
	if (rawCategories.includes("sql")) return { ok: false, error: "sql_never_blocks" };
	if (!rawCategories.every(isBehaviorBlockable)) return { ok: false, error: "block_categories" };
	const blockCategories = BEHAVIOR_BLOCKABLE.filter((c) => rawCategories.includes(c));
	return { ok: true, settings: { mode: b.mode, learningDays: learningDays as number, relearnDays: relearnDays as number, blockCategories } };
}

/** A key a request names, checked; `prefix` allows a hand-written SQL prefix. */
export function parseBehaviorKey(b: Record<string, unknown>, options: { prefix?: boolean } = {}): { ok: true; key: BehaviorKey } | { ok: false; error: BehaviorParseError } {
	if (!isBehaviorCategory(b.category)) return { ok: false, error: "category" };
	const route = behaviorRouteOf(b.route);
	if (route === null) return { ok: false, error: "route" };
	const shape = typeof b.shape === "string" ? b.shape.trim() : b.shape;
	if (!isBehaviorShape(b.category, shape, options)) return { ok: false, error: "shape" };
	return { ok: true, key: { route, category: b.category, shape } };
}

/** An admin decision request, checked; nothing is written for one that fails. `isApp` checks an app name. */
export function parseBehaviorDecision(raw: unknown, isApp: (v: unknown) => string | null): { ok: true; input: BehaviorDecisionInput } | { ok: false; error: BehaviorParseError } {
	const b = obj(raw);
	if (!b) return { ok: false, error: "malformed" };
	const app = isApp(b.app);
	if (!app) return { ok: false, error: "app" };
	if (typeof b.op !== "string" || !(BEHAVIOR_OPS as readonly string[]).includes(b.op)) return { ok: false, error: "op" };
	const op = b.op as BehaviorOp;
	if (b.note !== undefined && b.note !== null && typeof b.note !== "string") return { ok: false, error: "note" };
	const note = typeof b.note === "string" ? b.note.trim() : "";
	if (note.length > BEHAVIOR_NOTE_MAX) return { ok: false, error: "note" };
	if (op === "start") {
		if (b.settings === undefined || b.settings === null) return { ok: true, input: { op, app, note, settings: null } };
		const s = parseBehaviorSettings(b.settings);
		return s.ok ? { ok: true, input: { op, app, note, settings: s.settings } } : s;
	}
	if (op === "settings") {
		const s = parseBehaviorSettings(b.settings);
		return s.ok ? { ok: true, input: { op, app, note, settings: s.settings } } : s;
	}
	if (op === "reset") return { ok: true, input: { op, app, note } };
	if (op === "remove") {
		if (typeof b.entryId !== "string" || !ENTRY_ID.test(b.entryId)) return { ok: false, error: "entry" };
		return { ok: true, input: { op, app, note, entryId: b.entryId } };
	}
	const key = parseBehaviorKey(b, { prefix: op === "manual" });
	if (!key.ok) return key;
	if (op === "manual") {
		const list = b.list === undefined ? "profile" : b.list;
		if (list !== "profile" && list !== "deny") return { ok: false, error: "list" };
		if (list === "deny" && key.key.category === "sql") return { ok: false, error: "sql_never_blocks" };
		return { ok: true, input: { op, app, note, key: list === "deny" ? { ...key.key, route: BEHAVIOR_WHOLE_APP } : key.key, list } };
	}
	if (op === "deny" && key.key.category === "sql") return { ok: false, error: "sql_never_blocks" };
	// Deny shapes are app-wide (the signed config's deny has no route).
	return { ok: true, input: { op, app, note, key: op === "deny" ? { ...key.key, route: BEHAVIOR_WHOLE_APP } : key.key } };
}

/** What a behavior decision changed, recorded on the queue decision so undo can put back exactly that. */
export type BehaviorSettingsDigest = {
	mode: BehaviorMode;
	learningDays: number;
	relearnDays: number;
	blockCategories: BehaviorBlockable[];
	learningStartedAt: string | null;
	learningUntil: string | null;
	profileBuiltAt: string | null;
};

export type BehaviorEntrySnapshot = { status: BehaviorEntryStatus; source: BehaviorEntrySource; sourceVersion: string; removed: boolean };

export const behaviorSettingsDigest = (s: BehaviorState): BehaviorSettingsDigest => ({
	mode: s.mode,
	learningDays: s.learningDays,
	relearnDays: s.relearnDays,
	blockCategories: [...s.blockCategories],
	learningStartedAt: s.learningStartedAt ? s.learningStartedAt.toISOString() : null,
	learningUntil: s.learningUntil ? s.learningUntil.toISOString() : null,
	profileBuiltAt: s.profileBuiltAt ? s.profileBuiltAt.toISOString() : null,
});

/** Whether two digests are the same (what undo checks before it puts settings back). */
export const sameBehaviorDigest = (a: BehaviorSettingsDigest, b: BehaviorSettingsDigest): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---- What the admin page reads ----------------------------------------------------

export type BehaviorEntryView = BehaviorKey & {
	id: string;
	status: BehaviorEntryStatus;
	source: BehaviorEntrySource;
	sourceVersion: string;
	/** From the observations; 0 and null for a shape the app was never seen to use (a hand-written entry). */
	count: number;
	firstSeen: string | null;
	lastSeen: string | null;
	createdAt: string;
	knownBad: BehaviorKnownBad | null;
};

/** A shape the app was seen to use that is in no list: new since the profile was learned. */
export type BehaviorNovelView = BehaviorKey & { count: number; firstSeen: string; lastSeen: string; firstVersion: string; knownBad: BehaviorKnownBad | null };

export type BehaviorStateView = {
	mode: BehaviorMode;
	learningDays: number;
	relearnDays: number;
	blockCategories: BehaviorBlockable[];
	learningStartedAt: string | null;
	learningUntil: string | null;
	profileBuiltAt: string | null;
	profileVersion: number;
	appVersion: string;
	relearnVersion: string;
	relearnUntil: string | null;
	droppedShapes: number;
	lastReportAt: string | null;
};

export type BehaviorProfileResponse = {
	app: string;
	/** Settings were saved for the app (else the defaults: off). */
	saved: boolean;
	state: BehaviorStateView;
	phase: BehaviorPhase;
	signedMode: BehaviorSignedMode;
	entries: BehaviorEntryView[];
	novel: BehaviorNovelView[];
	/** Shapes in the signed config (profile and deny) out of the limit. */
	signedShapes: number;
	/** More shapes were observed than the page lists. */
	novelTruncated: boolean;
	/** The app's behavior decisions in force, newest first (each can be undone through the decision queue). */
	history: BehaviorHistoryItem[];
	canManage: boolean;
};

/** A behavior decision as the page lists it (a queue decision of action `behavior`). */
export type BehaviorHistoryItem = {
	id: string;
	op: string;
	key: BehaviorKey | null;
	count: number | null;
	review: number | null;
	truncated: number | null;
	version: string | null;
	note: string | null;
	decidedAt: string;
	/** null: the scheduled learning job. */
	decidedBy: string | null;
};

/** SHIELD: security drill-down — the events behind a behavior (Security → RASP, filtered by app, rule and shape). */
export function behaviorEventsHref(app: string, key: { category: string; shape?: string }): string {
	const q = new URLSearchParams({ app, attack: "novel_behavior", rule: `behavior.${key.category}` });
	if (key.shape) q.set("shape", key.shape);
	return `/security/rasp?${q.toString()}`;
}

/** The Behavior tab of one app (Security → Rules → Protection settings → RASP). */
export function behaviorProfileHref(app: string): string {
	const q = new URLSearchParams({ tab: "settings", section: "rasp", raspTab: "behavior", app });
	return `/security/rules?${q.toString()}`;
}

/** The category a `behavior.<category>` rule names, or null. */
export function behaviorCategoryOfRule(rule: string): BehaviorCategory | null {
	const tail = rule.startsWith("behavior.") ? rule.slice("behavior.".length) : "";
	return isBehaviorCategory(tail) ? tail : null;
}
