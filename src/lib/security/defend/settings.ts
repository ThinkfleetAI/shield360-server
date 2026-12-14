// SHIELD: Defend — the environment's Defend settings and the report and
// decide request shapes, checked the same way in the routes and the console.
// Pure and client-safe.

// SHIELD: honeypot controls — the owner's rule: any trap hit blocks the client everywhere, and it
// cannot be lowered. Block is the only trap action; how long it lasts is the setting.
export const TRAP_ACTIONS = ["block"] as const;
export type TrapAction = (typeof TRAP_ACTIONS)[number];

export type DefendSettingsView = { trapAction: TrapAction; trapTtlMinutes: number; killSwitch: boolean; containAgents: boolean; updatedAt: string | null };

/** Trap hits block by default: no person and no verified agent ever reaches a trap, so a hit is near certain. */
export const DEFEND_DEFAULTS: Omit<DefendSettingsView, "updatedAt"> = { trapAction: "block", trapTtlMinutes: 60, killSwitch: false, containAgents: false };

export const DEFEND_LIMITS = {
	minTrapTtlMinutes: 1,
	maxTrapTtlMinutes: 24 * 60,
	reportBatch: 100,
	reportBytes: 256 * 1024,
	reasons: 16,
	reason: 64,
	ruleIds: 16,
	path: 256,
	app: 128,
	decideRuleIds: 32,
} as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A settings change: every field optional, each checked; null when anything is not valid. */
export function parseSettingsInput(raw: unknown): Partial<Omit<DefendSettingsView, "updatedAt">> | null {
	if (!isObj(raw)) return null;
	const out: Partial<Omit<DefendSettingsView, "updatedAt">> = {};
	if (raw.trapAction !== undefined) {
		if (!(TRAP_ACTIONS as readonly unknown[]).includes(raw.trapAction)) return null;
		out.trapAction = raw.trapAction as TrapAction;
	}
	if (raw.trapTtlMinutes !== undefined) {
		const n = raw.trapTtlMinutes;
		if (typeof n !== "number" || !Number.isInteger(n) || n < DEFEND_LIMITS.minTrapTtlMinutes || n > DEFEND_LIMITS.maxTrapTtlMinutes) return null;
		out.trapTtlMinutes = n;
	}
	if (raw.killSwitch !== undefined) {
		if (typeof raw.killSwitch !== "boolean") return null;
		out.killSwitch = raw.killSwitch;
	}
	if (raw.containAgents !== undefined) {
		if (typeof raw.containAgents !== "boolean") return null;
		out.containAgents = raw.containAgents;
	}
	return Object.keys(out).length ? out : null;
}

export const EVENT_KINDS = ["decision", "trap_hit", "failed_login"] as const;
export type DefendEventKind = (typeof EVENT_KINDS)[number];
const DECISIONS = ["allow", "deny", "challenge", "require_sign_in"] as const;
// SHIELD: AI attack agents — Defend now reports attack tools and agents (sdk/rasp/README.md "AI attack agents").
const CLIENT_TYPES = ["human", "verified_agent", "unverified_automation", "suspected_ai_agent", "ai_attack_agent", "scanner"] as const;
const CODE = /^[a-z0-9_.:-]{1,64}$/;
const RULE_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const METHOD = /^[A-Z]{3,16}$/;
const SDK = /^[a-z0-9_-]{0,24}$/;
const VERSION = /^[A-Za-z0-9._+-]{0,32}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

export type ReportedEvent = {
	kind: DefendEventKind;
	decision: string;
	monitored: boolean;
	clientType: string;
	clientIp: string;
	path: string;
	method: string;
	reasons: string[];
	ruleIds: string[];
	count: number;
	occurredAt: Date;
};

export type ParsedReport = { ok: true; app: string; sdk: string; sdkVersion: string; events: ReportedEvent[] } | { ok: false; error: string; index?: number };

/** Strips the query and fragment; the path only. */
const pathOnly = (p: string) => p.split(/[?#]/)[0].slice(0, DEFEND_LIMITS.path);

/**
 * A report batch, all or nothing: the first bad event is named. A path keeps
 * no query string; a reason or rule id is a code, never free text.
 */
export function parseReport(raw: unknown, isAddress: (s: string) => boolean, appName: (s: unknown) => string, now = new Date()): ParsedReport {
	if (!isObj(raw)) return { ok: false, error: "body" };
	const app = appName(raw.app);
	if (!app) return { ok: false, error: "app" };
	const sdk = typeof raw.sdk === "string" && SDK.test(raw.sdk) ? raw.sdk : "";
	const sdkVersion = typeof raw.sdkVersion === "string" && VERSION.test(raw.sdkVersion) ? raw.sdkVersion : "";
	if (!Array.isArray(raw.events)) return { ok: false, error: "events" };
	if (raw.events.length > DEFEND_LIMITS.reportBatch) return { ok: false, error: "batch" };
	const events: ReportedEvent[] = [];
	const oldest = now.getTime() - 24 * 3600_000;
	for (let i = 0; i < raw.events.length; i++) {
		const e = raw.events[i];
		const bad = (error: string): ParsedReport => ({ ok: false, error, index: i });
		if (!isObj(e)) return bad("event");
		if (!(EVENT_KINDS as readonly unknown[]).includes(e.kind)) return bad("kind");
		const decision = e.decision === undefined ? "" : e.decision;
		if (decision !== "" && !(DECISIONS as readonly unknown[]).includes(decision)) return bad("decision");
		const clientType = e.clientType === undefined ? "" : e.clientType;
		if (clientType !== "" && !(CLIENT_TYPES as readonly unknown[]).includes(clientType)) return bad("clientType");
		const ip = e.ip === undefined ? "" : e.ip;
		if (typeof ip !== "string" || (ip !== "" && !isAddress(ip))) return bad("ip");
		const path = e.path === undefined ? "" : e.path;
		if (typeof path !== "string" || CONTROL.test(path) || (path !== "" && !path.startsWith("/"))) return bad("path");
		const method = e.method === undefined ? "" : e.method;
		if (typeof method !== "string" || (method !== "" && !METHOD.test(method))) return bad("method");
		const reasons = e.reasons === undefined ? [] : e.reasons;
		if (!Array.isArray(reasons) || reasons.length > DEFEND_LIMITS.reasons || !reasons.every((r) => typeof r === "string" && CODE.test(r))) return bad("reasons");
		const ruleIds = e.ruleIds === undefined ? [] : e.ruleIds;
		if (!Array.isArray(ruleIds) || ruleIds.length > DEFEND_LIMITS.ruleIds || !ruleIds.every((r) => typeof r === "string" && RULE_ID.test(r))) return bad("ruleIds");
		const count = e.count === undefined ? 1 : e.count;
		if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 1_000_000) return bad("count");
		const at = typeof e.at === "string" ? new Date(e.at) : now;
		if (Number.isNaN(at.getTime())) return bad("at");
		// A time far off is clamped to now: the event is kept, the clock is not trusted.
		const occurredAt = at.getTime() > now.getTime() + 300_000 || at.getTime() < oldest ? now : at;
		events.push({
			kind: e.kind as DefendEventKind,
			decision: decision as string,
			monitored: e.monitored === true,
			clientType: clientType as string,
			clientIp: ip,
			path: pathOnly(path),
			method,
			reasons: reasons as string[],
			ruleIds: ruleIds as string[],
			count,
			occurredAt,
		});
	}
	return { ok: true, app, sdk, sdkVersion, events };
}

/** POST /api/defend/decide: which rate rules this client is over, counted across every instance. */
export type ParsedDecide = { ok: true; app: string; ip: string; ruleIds: string[] } | { ok: false; error: string };

export function parseDecide(raw: unknown, isAddress: (s: string) => boolean, appName: (s: unknown) => string): ParsedDecide {
	if (!isObj(raw)) return { ok: false, error: "body" };
	const app = appName(raw.app);
	if (!app) return { ok: false, error: "app" };
	if (typeof raw.ip !== "string" || !isAddress(raw.ip) || raw.ip.includes("/")) return { ok: false, error: "ip" };
	if (!Array.isArray(raw.ruleIds) || !raw.ruleIds.length || raw.ruleIds.length > DEFEND_LIMITS.decideRuleIds || !raw.ruleIds.every((r) => typeof r === "string" && RULE_ID.test(r))) return { ok: false, error: "ruleIds" };
	return { ok: true, app, ip: raw.ip, ruleIds: Array.from(new Set(raw.ruleIds as string[])) };
}

/** One stored event as the console shows it (the client address masked unless the reader may see it). */
export type DefendEventView = {
	id: string;
	app: string;
	kind: string;
	decision: string;
	monitored: boolean;
	clientType: string;
	clientIp: string;
	path: string;
	method: string;
	reasons: string[];
	ruleIds: string[];
	count: number;
	occurredAt: string;
};
