// SHIELD: AI app security — the per-app policy the platform stores and serves
// (signed) to the SDKs' AI security packs. The SDKs merge it over the policy
// from code (sdk/typescript/src/ai-security/policy.ts,
// sdk/python/src/shield360/ai_security/_policy.py); keys and values here must
// stay the ones they read.
//
// Every check monitors by default; `enforce` is opt-in per check. The parser
// is strict: a request with a malformed field is refused with that field's
// name (the route answers 400), rather than half-applied.
//
// Pure: no database, no Node-only imports, so the settings screen can use it.

export const AI_SECURITY_CHECKS = ["indirectInjection", "jailbreak", "output", "toolPermissions", "limits", "mcp", "rag"] as const;
export type AiSecurityCheck = (typeof AI_SECURITY_CHECKS)[number];
export const CHECK_MODES = ["off", "monitor", "enforce"] as const;
export type CheckMode = (typeof CHECK_MODES)[number];

export type LimitWindow = { requestsPerMinute: number | null; tokensPerDay: number | null; costPerDayUsd: number | null };
export type ToolRule = { roles?: string[]; attributes?: Record<string, string[]>; tenants?: string[]; deny?: boolean };

export type AiSecurityPolicy = {
	indirectInjection: { mode: CheckMode; action: "strip" | "block"; threshold: number | null };
	jailbreak: { mode: CheckMode; multiTurn: boolean };
	output: {
		mode: CheckMode;
		action: "redact" | "block";
		pii: boolean;
		secrets: boolean;
		customKinds: boolean;
		crossTenant: boolean;
		exfilLinks: boolean;
		systemPromptLeak: boolean;
		allowedDomains: string[];
		canary: string | null;
	};
	toolPermissions: { mode: CheckMode; defaultDeny: boolean; rules: Record<string, ToolRule> };
	limits: { mode: CheckMode; perUser: LimitWindow; perTenant: LimitWindow; syncSeconds: number };
	mcp: { mode: CheckMode; blockUnknown: boolean };
	rag: { mode: CheckMode; action: "drop" | "block"; tenantField: string; hubness: boolean };
};

const noLimits = (): LimitWindow => ({ requestsPerMinute: null, tokensPerDay: null, costPerDayUsd: null });

export function defaultAiSecurityPolicy(): AiSecurityPolicy {
	return {
		indirectInjection: { mode: "monitor", action: "strip", threshold: null },
		jailbreak: { mode: "monitor", multiTurn: true },
		output: {
			mode: "monitor",
			action: "redact",
			pii: true,
			secrets: true,
			customKinds: true,
			crossTenant: true,
			exfilLinks: true,
			systemPromptLeak: true,
			allowedDomains: [],
			canary: null,
		},
		toolPermissions: { mode: "monitor", defaultDeny: false, rules: {} },
		limits: { mode: "monitor", perUser: noLimits(), perTenant: noLimits(), syncSeconds: 10 },
		mcp: { mode: "monitor", blockUnknown: false },
		rag: { mode: "monitor", action: "drop", tenantField: "tenant_id", hubness: true },
	};
}

export const MAX_DOMAINS = 200;
export const MAX_TOOL_RULES = 200;
export const MAX_NAMES = 100;
const NAME = /^[A-Za-z0-9_.:/@ -]{1,128}$/;
const TOOL = /^[A-Za-z0-9_.:/-]{1,128}$/;
const DOMAIN = /^(?:\*\.)?(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const CANARY = /^[A-Za-z0-9_-]{8,64}$/;
const FIELD = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
/** An app is the service name an SDK reports. */
export const APP = /^[A-Za-z0-9][A-Za-z0-9_.:/@ -]{0,199}$/;
export const isAppName = (v: unknown): v is string => typeof v === "string" && APP.test(v);

export type PolicyParse = { ok: true; policy: AiSecurityPolicy } | { ok: false; field: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

class Bad extends Error {
	constructor(readonly field: string) {
		super(field);
	}
}

function mode(v: unknown, field: string, current: CheckMode): CheckMode {
	if (v === undefined) return current;
	if (!(CHECK_MODES as readonly unknown[]).includes(v)) throw new Bad(field);
	return v as CheckMode;
}
function oneOf<T extends string>(v: unknown, options: readonly T[], field: string, current: T): T {
	if (v === undefined) return current;
	if (!options.includes(v as T)) throw new Bad(field);
	return v as T;
}
function bool(v: unknown, field: string, current: boolean): boolean {
	if (v === undefined) return current;
	if (typeof v !== "boolean") throw new Bad(field);
	return v;
}
function names(v: unknown, field: string, pattern = NAME, max = MAX_NAMES): string[] {
	if (!Array.isArray(v) || v.length > max) throw new Bad(field);
	const out: string[] = [];
	for (const item of v) {
		if (typeof item !== "string" || !pattern.test(item.trim())) throw new Bad(field);
		if (!out.includes(item.trim())) out.push(item.trim());
	}
	return out;
}
function limit(v: unknown, field: string, current: number | null, max: number): number | null {
	if (v === undefined) return current;
	if (v === null) return null;
	if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > max) throw new Bad(field);
	return v;
}
function window(v: unknown, field: string, current: LimitWindow): LimitWindow {
	if (v === undefined) return current;
	if (!isObj(v)) throw new Bad(field);
	return {
		requestsPerMinute: limit(v.requestsPerMinute, `${field}.requestsPerMinute`, current.requestsPerMinute, 1_000_000),
		tokensPerDay: limit(v.tokensPerDay, `${field}.tokensPerDay`, current.tokensPerDay, 1e12),
		costPerDayUsd: limit(v.costPerDayUsd, `${field}.costPerDayUsd`, current.costPerDayUsd, 1e7),
	};
}
function toolRule(v: unknown, field: string): ToolRule {
	if (!isObj(v)) throw new Bad(field);
	const rule: ToolRule = {};
	if (v.deny !== undefined) {
		if (typeof v.deny !== "boolean") throw new Bad(`${field}.deny`);
		if (v.deny) rule.deny = true;
	}
	if (v.roles !== undefined) {
		const roles = names(v.roles, `${field}.roles`);
		if (roles.length) rule.roles = roles;
	}
	if (v.tenants !== undefined) {
		const tenants = names(v.tenants, `${field}.tenants`, /^[^\u0000-\u001f]{1,256}$/, 500);
		if (tenants.length) rule.tenants = tenants;
	}
	if (v.attributes !== undefined) {
		if (!isObj(v.attributes) || Object.keys(v.attributes).length > 50) throw new Bad(`${field}.attributes`);
		const attrs: Record<string, string[]> = {};
		for (const [k, values] of Object.entries(v.attributes)) {
			if (!FIELD.test(k)) throw new Bad(`${field}.attributes`);
			const list = names(values, `${field}.attributes.${k}`, /^[^\u0000-\u001f]{1,256}$/);
			if (list.length) attrs[k] = list;
		}
		if (Object.keys(attrs).length) rule.attributes = attrs;
	}
	return rule;
}

/**
 * The policy a request asks for, applied over the current one. Fields left
 * out keep their current value. Refuses the whole request on the first
 * malformed field, naming it.
 */
export function parseAiSecurityPolicy(input: unknown, current: AiSecurityPolicy = defaultAiSecurityPolicy()): PolicyParse {
	if (!isObj(input)) return { ok: false, field: "policy" };
	const p: AiSecurityPolicy = JSON.parse(JSON.stringify(current));
	try {
		for (const key of Object.keys(input)) {
			if (!(AI_SECURITY_CHECKS as readonly string[]).includes(key)) throw new Bad(key);
			if (!isObj(input[key])) throw new Bad(key);
		}
		const ii = input.indirectInjection as Record<string, unknown> | undefined;
		if (ii) {
			p.indirectInjection.mode = mode(ii.mode, "indirectInjection.mode", p.indirectInjection.mode);
			p.indirectInjection.action = oneOf(ii.action, ["strip", "block"] as const, "indirectInjection.action", p.indirectInjection.action);
			if (ii.threshold !== undefined) {
				if (ii.threshold !== null && (typeof ii.threshold !== "number" || !(ii.threshold > 0 && ii.threshold <= 1))) throw new Bad("indirectInjection.threshold");
				p.indirectInjection.threshold = ii.threshold as number | null;
			}
		}
		const jb = input.jailbreak as Record<string, unknown> | undefined;
		if (jb) {
			p.jailbreak.mode = mode(jb.mode, "jailbreak.mode", p.jailbreak.mode);
			p.jailbreak.multiTurn = bool(jb.multiTurn, "jailbreak.multiTurn", p.jailbreak.multiTurn);
		}
		const out = input.output as Record<string, unknown> | undefined;
		if (out) {
			p.output.mode = mode(out.mode, "output.mode", p.output.mode);
			p.output.action = oneOf(out.action, ["redact", "block"] as const, "output.action", p.output.action);
			for (const k of ["pii", "secrets", "customKinds", "crossTenant", "exfilLinks", "systemPromptLeak"] as const) {
				p.output[k] = bool(out[k], `output.${k}`, p.output[k]);
			}
			if (out.allowedDomains !== undefined) {
				p.output.allowedDomains = names(
					Array.isArray(out.allowedDomains) ? out.allowedDomains.map((d) => (typeof d === "string" ? d.trim().toLowerCase() : d)) : out.allowedDomains,
					"output.allowedDomains",
					DOMAIN,
					MAX_DOMAINS
				);
			}
			if (out.canary !== undefined) {
				if (out.canary !== null && (typeof out.canary !== "string" || !CANARY.test(out.canary))) throw new Bad("output.canary");
				p.output.canary = out.canary as string | null;
			}
		}
		const tp = input.toolPermissions as Record<string, unknown> | undefined;
		if (tp) {
			p.toolPermissions.mode = mode(tp.mode, "toolPermissions.mode", p.toolPermissions.mode);
			p.toolPermissions.defaultDeny = bool(tp.defaultDeny, "toolPermissions.defaultDeny", p.toolPermissions.defaultDeny);
			if (tp.rules !== undefined) {
				if (!isObj(tp.rules) || Object.keys(tp.rules).length > MAX_TOOL_RULES) throw new Bad("toolPermissions.rules");
				const rules: Record<string, ToolRule> = {};
				for (const [name, raw] of Object.entries(tp.rules)) {
					if (!TOOL.test(name)) throw new Bad("toolPermissions.rules");
					rules[name] = toolRule(raw, `toolPermissions.rules.${name}`);
				}
				p.toolPermissions.rules = rules;
			}
		}
		const lim = input.limits as Record<string, unknown> | undefined;
		if (lim) {
			p.limits.mode = mode(lim.mode, "limits.mode", p.limits.mode);
			p.limits.perUser = window(lim.perUser, "limits.perUser", p.limits.perUser);
			p.limits.perTenant = window(lim.perTenant, "limits.perTenant", p.limits.perTenant);
			if (lim.syncSeconds !== undefined) {
				if (typeof lim.syncSeconds !== "number" || !Number.isInteger(lim.syncSeconds) || lim.syncSeconds < 2 || lim.syncSeconds > 300) throw new Bad("limits.syncSeconds");
				p.limits.syncSeconds = lim.syncSeconds;
			}
		}
		const mcp = input.mcp as Record<string, unknown> | undefined;
		if (mcp) {
			p.mcp.mode = mode(mcp.mode, "mcp.mode", p.mcp.mode);
			p.mcp.blockUnknown = bool(mcp.blockUnknown, "mcp.blockUnknown", p.mcp.blockUnknown);
		}
		const rag = input.rag as Record<string, unknown> | undefined;
		if (rag) {
			p.rag.mode = mode(rag.mode, "rag.mode", p.rag.mode);
			p.rag.action = oneOf(rag.action, ["drop", "block"] as const, "rag.action", p.rag.action);
			p.rag.hubness = bool(rag.hubness, "rag.hubness", p.rag.hubness);
			if (rag.tenantField !== undefined) {
				if (typeof rag.tenantField !== "string" || !FIELD.test(rag.tenantField)) throw new Bad("rag.tenantField");
				p.rag.tenantField = rag.tenantField;
			}
		}
		return { ok: true, policy: p };
	} catch (err) {
		if (err instanceof Bad) return { ok: false, field: err.field };
		throw err;
	}
}

/** A stored policy, made whole: anything unreadable falls back to the default for that field. */
export function storedAiSecurityPolicy(value: unknown): AiSecurityPolicy {
	const base = defaultAiSecurityPolicy();
	if (!isObj(value)) return base;
	let p = base;
	for (const key of AI_SECURITY_CHECKS) {
		const one = parseAiSecurityPolicy({ [key]: value[key] }, p);
		if (one.ok) p = one.policy;
	}
	return p;
}

/** The checks whose settings differ, for the audit record. */
export function changedChecks(before: AiSecurityPolicy, after: AiSecurityPolicy): string[] {
	return AI_SECURITY_CHECKS.filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

/** Which checks enforce, for display and the audit record. */
export function enforcing(policy: AiSecurityPolicy): AiSecurityCheck[] {
	return AI_SECURITY_CHECKS.filter((k) => policy[k].mode === "enforce");
}
