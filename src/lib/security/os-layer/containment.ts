// SHIELD: virtual patching, OS layer — runtime containment by the controller
// (shield360-controller/internal/containment). Pure and browser-safe: the
// shapes, limits and checks shared by the poll (what goes to a controller and
// what comes back), the containment routes and the Known CVEs screen. The
// Prisma reads and writes are in containment-store.ts.
//
// A policy is per environment and target: the host ("host:<node>") or a
// workload (its service name, as the controller names it everywhere). It
// watches what exploitation does next: execs of binaries outside the learned
// or allowed set, writes into executable paths, outbound connections to new
// addresses. Monitor reports; block (a second, confirmed step) stops it past
// the learning period, by BPF LSM deny where the controller has it, else by
// SIGKILL after the fact, which the controller reports and the screen says.
//
// Everything a controller sends is untrusted: parseContainmentReport coerces,
// clips and drops; nothing malformed is stored. What is sent to a controller
// is built from stored rows and checked again by validateContainmentConfig
// (lib/platform/controller/validate-config.ts) before it leaves.

import { appNameOf } from "@/lib/security/app-identity";

/** VirtualPatchProtection.layer for containment switched on from Known CVEs. */
export const CONTAINMENT_LAYER = "containment";

export const CONTAINMENT_MODES = ["off", "monitor", "block"] as const;
export type ContainmentMode = (typeof CONTAINMENT_MODES)[number];
export const containmentRank = (m: ContainmentMode) => CONTAINMENT_MODES.indexOf(m);

export const DEFAULT_LEARNING_HOURS = 24;
export const MAX_LEARNING_HOURS = 720;
/** Matches the controller's caps (internal/containment/policy.go). */
export const MAX_CONTAINMENT_POLICIES = 64;
export const MAX_CONTAINMENT_LIST = 256;
export const MAX_PROTECTED_PATHS = 32;
export const MAX_CONTAINMENT_PATH = 256;
/** What one poll may carry back. */
export const MAX_CONTAINMENT_EVENTS = 200;
export const MAX_LEARNED_TARGETS = 64;

export const CONTAINMENT_KINDS = ["exec", "write", "connect"] as const;
export type ContainmentKind = (typeof CONTAINMENT_KINDS)[number];
export const CONTAINMENT_ACTIONS = ["reported", "denied", "killed", "kill_failed", "spared"] as const;
export type ContainmentAction = (typeof CONTAINMENT_ACTIONS)[number];
export const CONTAINMENT_MECHANISMS = ["bpf_lsm", "proc_connector", "proc_poll", "fanotify", "proc_scan", "sigkill", "none"] as const;
export type ContainmentMechanism = (typeof CONTAINMENT_MECHANISMS)[number];

export type ContainmentAllow = { exec: string[]; write: string[]; hosts: string[]; protectedPaths: string[] };
export type ContainmentLearned = { exec: string[]; write: string[]; hosts: string[] };

/** The host's own target. */
export const isHostTarget = (target: string) => target.startsWith("host:");
export const hostTargetOf = (node: string) => `host:${node}`;

/** A target name: an app name (the controller's naming), "host:<node>" included. */
export const containmentTargetOf = (v: unknown): string => appNameOf(v);

/** An absolute, clean path (a directory ends in "/"): no "..", no glob, no control characters. Same rule as the controller's ValidPath. */
export function isContainmentPath(s: unknown): s is string {
	if (typeof s !== "string" || !s || s.length > MAX_CONTAINMENT_PATH || s[0] !== "/") return false;
	// eslint-disable-next-line no-control-regex
	if (/[\x00-\x1f\x7f*?[\\]/.test(s)) return false;
	const trimmed = s.length > 1 && s.endsWith("/") ? s.slice(0, -1) : s;
	if (trimmed !== "/" && (trimmed.includes("//") || trimmed.endsWith("/"))) return false;
	return !trimmed.split("/").some((seg) => seg === "." || seg === "..");
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-fA-F:.]{2,45}$/;

/** "ip:port", "[v6]:port", "ip:*" or "*:port" (not both wildcards). */
export function isHostPattern(s: unknown): s is string {
	if (typeof s !== "string" || !s || s.length > 64) return false;
	const i = s.lastIndexOf(":");
	if (i <= 0 || i === s.length - 1) return false;
	let host = s.slice(0, i);
	const port = s.slice(i + 1);
	if (host === "*" && port === "*") return false;
	if (host !== "*") {
		if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
		else if (host.includes(":")) return false;
		if (!IPV4.test(host) && !(host.includes(":") && IPV6.test(host))) return false;
	}
	if (port !== "*") {
		if (!/^\d{1,5}$/.test(port)) return false;
		const n = Number(port);
		if (n < 1 || n > 65535) return false;
	}
	return true;
}

const strings = (v: unknown, ok: (s: unknown) => boolean, max: number): string[] => {
	if (!Array.isArray(v)) return [];
	const out: string[] = [];
	for (const s of v) {
		if (out.length >= max) break;
		if (ok(s) && !out.includes(s as string)) out.push(s as string);
	}
	return out;
};

/** Stored allow lists, coerced (a stored row is trusted less than code). */
export function allowOf(raw: unknown): ContainmentAllow {
	const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	return {
		exec: strings(o.exec, isContainmentPath, MAX_CONTAINMENT_LIST),
		write: strings(o.write, isContainmentPath, MAX_CONTAINMENT_LIST),
		hosts: strings(o.hosts, isHostPattern, MAX_CONTAINMENT_LIST),
		protectedPaths: strings(o.protectedPaths, (s) => isContainmentPath(s) && s !== "/", MAX_PROTECTED_PATHS),
	};
}

export function learnedOf(raw: unknown): ContainmentLearned {
	const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
	return {
		exec: strings(o.exec, isContainmentPath, MAX_CONTAINMENT_LIST),
		write: strings(o.write, isContainmentPath, MAX_CONTAINMENT_LIST),
		hosts: strings(o.hosts, isHostPattern, MAX_CONTAINMENT_LIST),
	};
}

/** What a controller learned, added to what was learned before (deduplicated, capped). */
export function mergeLearned(base: ContainmentLearned, delta: Partial<ContainmentLearned>): ContainmentLearned {
	const merge = (a: string[], b: string[] | undefined, ok: (s: unknown) => boolean) => {
		const out = [...a];
		for (const s of b ?? []) {
			if (out.length >= MAX_CONTAINMENT_LIST) break;
			if (ok(s) && !out.includes(s)) out.push(s);
		}
		return out;
	};
	return { exec: merge(base.exec, delta.exec, isContainmentPath), write: merge(base.write, delta.write, isContainmentPath), hosts: merge(base.hosts, delta.hosts, isHostPattern) };
}

export type AllowEditError = "fields" | "target" | "exec" | "write" | "hosts" | "protected" | "learning";
export type AllowEdit = { target: string; allow: ContainmentAllow; learningHours?: number };

const EDIT_KEYS = new Set(["target", "exec", "write", "hosts", "protectedPaths", "learningHours"]);

/** A PATCH of a target's allow lists: every list replaced whole, each entry checked; one bad entry refuses the edit (400), nothing is dropped silently. */
export function parseAllowEdit(raw: unknown): { ok: true; edit: AllowEdit } | { ok: false; error: AllowEditError } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "fields" };
	const b = raw as Record<string, unknown>;
	if (Object.keys(b).some((k) => !EDIT_KEYS.has(k))) return { ok: false, error: "fields" };
	const target = containmentTargetOf(b.target);
	if (!target || target !== b.target) return { ok: false, error: "target" };
	const list = (v: unknown, ok: (s: unknown) => boolean, max: number) => (v === undefined ? [] : Array.isArray(v) && v.length <= max && v.every(ok) ? Array.from(new Set(v as string[])) : null);
	const exec = list(b.exec, isContainmentPath, MAX_CONTAINMENT_LIST);
	if (!exec) return { ok: false, error: "exec" };
	const write = list(b.write, isContainmentPath, MAX_CONTAINMENT_LIST);
	if (!write) return { ok: false, error: "write" };
	const hosts = list(b.hosts, isHostPattern, MAX_CONTAINMENT_LIST);
	if (!hosts) return { ok: false, error: "hosts" };
	const protectedPaths = list(b.protectedPaths, (s) => isContainmentPath(s) && s !== "/", MAX_PROTECTED_PATHS);
	if (!protectedPaths) return { ok: false, error: "protected" };
	let learningHours: number | undefined;
	if (b.learningHours !== undefined) {
		if (typeof b.learningHours !== "number" || !Number.isInteger(b.learningHours) || b.learningHours < 0 || b.learningHours > MAX_LEARNING_HOURS) return { ok: false, error: "learning" };
		learningHours = b.learningHours;
	}
	return { ok: true, edit: { target, allow: { exec, write, hosts, protectedPaths }, ...(learningHours !== undefined ? { learningHours } : {}) } };
}

// ------------------------------------------------------------- to the controller

/** One policy as the controller reads it (internal/containment/policy.go wirePolicy). */
export type WirePolicy = {
	target: string;
	mode: "monitor" | "block";
	learn_until: string;
	allow_exec: string[];
	allow_write: string[];
	allow_hosts: string[];
	learned_exec: string[];
	learned_write: string[];
	learned_hosts: string[];
	protected_paths: string[];
	watch: { exec: boolean; write: boolean; connect: boolean };
};
export type ContainmentConfig = { policies: WirePolicy[] };

export type PolicyRow = { target: string; mode: string; learnUntil: Date | null; allow: unknown; learned: unknown };

/**
 * The policies for one controller: every policy in force of its environment,
 * except other nodes' host targets (a workload may run on any node). Bounded.
 */
export function wirePolicies(rows: PolicyRow[], nodeName: string): WirePolicy[] {
	const host = nodeName ? hostTargetOf(nodeName) : "";
	const out: WirePolicy[] = [];
	for (const r of [...rows].sort((a, b) => a.target.localeCompare(b.target))) {
		if (out.length >= MAX_CONTAINMENT_POLICIES) break;
		if (r.mode !== "monitor" && r.mode !== "block") continue;
		if (!containmentTargetOf(r.target)) continue;
		if (isHostTarget(r.target) && r.target !== host) continue;
		const allow = allowOf(r.allow);
		const learned = learnedOf(r.learned);
		out.push({
			target: r.target,
			mode: r.mode,
			learn_until: r.learnUntil ? r.learnUntil.toISOString().replace(/\.\d{3}Z$/, "Z") : "",
			allow_exec: allow.exec,
			allow_write: allow.write,
			allow_hosts: allow.hosts,
			learned_exec: learned.exec,
			learned_write: learned.write,
			learned_hosts: learned.hosts,
			protected_paths: allow.protectedPaths,
			watch: { exec: true, write: true, connect: true },
		});
	}
	return out;
}

// ------------------------------------------------------------- from the controller

export type ContainmentEventIn = {
	target: string;
	kind: ContainmentKind;
	action: ContainmentAction;
	mechanism: ContainmentMechanism;
	exe: string;
	parentExe: string;
	args: string;
	path: string;
	dst: string;
	count: number;
	at: string;
};
export type LearnedIn = { target: string } & ContainmentLearned;
export type MechanismsIn = { exec: ContainmentMechanism; write: ContainmentMechanism; connect: ContainmentMechanism; enforce: ContainmentMechanism; connectEnforce: ContainmentMechanism; reason: string };
export type TargetStateIn = { target: string; mode: string; learning: boolean; learnedFull: boolean; namespaces: number };
export type ContainmentStateIn = { mechanisms: MechanismsIn; kernel: string; bpfLsm: boolean; targets: TargetStateIn[]; rejected: number; dropped: number };
export type ContainmentReport = { events: ContainmentEventIn[]; learned: LearnedIn[]; state: ContainmentStateIn | null };

// eslint-disable-next-line no-control-regex
const clip = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\x00-\x1f\x7f]/g, "").slice(0, max) : "");
const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => ((list as readonly unknown[]).includes(v) ? (v as T) : fallback);
const REASON = /^[a-z_]{1,40}$/;

/**
 * Args arrive redacted by the controller (flag names, "*" for values); here
 * anything that is not a flag name or "*" becomes "*" again, so a controller
 * that did not redact cannot store a value.
 */
export function redactArgs(v: unknown): string {
	if (!Array.isArray(v)) return "";
	return v
		.slice(0, 9)
		.map((a) => {
			if (typeof a !== "string") return "*";
			if (a === "…" || a === "*") return a;
			const m = /^(--?[A-Za-z0-9][A-Za-z0-9_.-]{0,62})(=\*)?$/.exec(a);
			return m ? m[1] + (m[2] ?? "") : "*";
		})
		.join(" ");
}

function eventOf(raw: unknown, now: Date): ContainmentEventIn | null {
	if (!raw || typeof raw !== "object") return null;
	const e = raw as Record<string, unknown>;
	const target = containmentTargetOf(e.target);
	if (!target || !(CONTAINMENT_KINDS as readonly unknown[]).includes(e.kind) || !(CONTAINMENT_ACTIONS as readonly unknown[]).includes(e.action)) return null;
	const at = typeof e.at === "string" ? Date.parse(e.at) : NaN;
	// A time the controller cannot have seen (an hour ahead, or a week back) is the poll's.
	const when = Number.isFinite(at) && at <= now.getTime() + 3_600_000 && at >= now.getTime() - 7 * 86_400_000 ? new Date(at) : now;
	const count = typeof e.count === "number" && Number.isFinite(e.count) ? Math.min(Math.max(1, Math.floor(e.count)), 1_000_000) : 1;
	const dst = clip(e.dst, 64);
	return {
		target,
		kind: e.kind as ContainmentKind,
		action: e.action as ContainmentAction,
		mechanism: oneOf(e.mechanism, CONTAINMENT_MECHANISMS, "none"),
		exe: clip(e.exe, MAX_CONTAINMENT_PATH),
		parentExe: clip(e.parent_exe, MAX_CONTAINMENT_PATH),
		args: redactArgs(e.args),
		path: clip(e.path, MAX_CONTAINMENT_PATH),
		dst: dst && isHostPattern(dst) && !dst.includes("*") ? dst : "",
		count,
		at: when.toISOString(),
	};
}

function mechanismsOf(raw: unknown): MechanismsIn {
	const m = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const mech = (v: unknown) => oneOf(v, CONTAINMENT_MECHANISMS, "none");
	return {
		exec: mech(m.exec),
		write: mech(m.write),
		connect: mech(m.connect),
		enforce: mech(m.enforce),
		connectEnforce: mech(m.connect_enforce),
		reason: typeof m.reason === "string" && REASON.test(m.reason) ? m.reason : "",
	};
}

/** The containment part of a controller's poll body, checked and bounded; an absent or malformed part is empty. */
export function parseContainmentReport(body: Record<string, unknown>, now: Date): ContainmentReport {
	const events = (Array.isArray(body.containment_events) ? body.containment_events : [])
		.slice(0, MAX_CONTAINMENT_EVENTS)
		.map((e) => eventOf(e, now))
		.filter((e): e is ContainmentEventIn => e !== null);
	const learned: LearnedIn[] = [];
	for (const raw of (Array.isArray(body.containment_learned) ? body.containment_learned : []).slice(0, MAX_LEARNED_TARGETS)) {
		if (!raw || typeof raw !== "object") continue;
		const r = raw as Record<string, unknown>;
		const target = containmentTargetOf(r.target);
		if (!target) continue;
		learned.push({ target, ...learnedOf({ exec: r.exec, write: r.write, hosts: r.hosts }) });
	}
	let state: ContainmentStateIn | null = null;
	const s = body.containment_state;
	if (s && typeof s === "object" && !Array.isArray(s)) {
		const o = s as Record<string, unknown>;
		const targets: TargetStateIn[] = [];
		for (const raw of (Array.isArray(o.targets) ? o.targets : []).slice(0, MAX_CONTAINMENT_POLICIES)) {
			if (!raw || typeof raw !== "object") continue;
			const t = raw as Record<string, unknown>;
			const target = containmentTargetOf(t.target);
			if (!target) continue;
			targets.push({
				target,
				mode: oneOf(t.mode, ["monitor", "block"] as const, "monitor"),
				learning: t.learning === true,
				learnedFull: t.learned_full === true,
				namespaces: typeof t.namespaces === "number" && Number.isFinite(t.namespaces) ? Math.min(Math.max(0, Math.floor(t.namespaces)), 10_000) : 0,
			});
		}
		state = {
			mechanisms: mechanismsOf(o.mechanisms),
			kernel: clip(o.kernel, 64),
			bpfLsm: o.bpf_lsm === true,
			targets,
			rejected: Array.isArray(o.rejected) ? Math.min(o.rejected.length, 100) : 0,
			dropped: typeof o.dropped === "number" && Number.isFinite(o.dropped) ? Math.min(Math.max(0, Math.floor(o.dropped)), 1_000_000) : 0,
		};
	}
	return { events, learned, state };
}

// ------------------------------------------------------------- what the screen shows

/** What block mode actually does on that controller, in one word for the UI. */
export type EnforcementKind = "deny" | "kill" | "report_only" | "unknown";

export function enforcementOf(m: Pick<MechanismsIn, "enforce"> | null | undefined): EnforcementKind {
	if (!m) return "unknown";
	if (m.enforce === "bpf_lsm") return "deny";
	if (m.enforce === "sigkill") return "kill";
	return "report_only";
}

/** A containment event as the screen reads it. */
export type ContainmentEventView = ContainmentEventIn;
