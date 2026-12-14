import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { AgentGatewayError } from "../identity";
import { matchesPattern, normalisePattern } from "../approvals/rules";
import { copilotToolName } from "../copilot-schema";

// SHIELD: Shield Protect — action policies: structured constraints on what an
// agent may do with a tool, decided on the call's canonical arguments.
//
// A policy names the tools (patterns) and agents it covers, conditions that
// must all hold, and an effect: allow, deny, or require approval. Limits add
// a cumulative cap on a numeric argument, or on the number of calls, over a
// window (an hour, a day, a month), per agent or across the policy, reserved
// before the call runs.
//
// Conditions are data, never code: a path into the arguments, one operator
// from a fixed set, and a literal value. There is no expression language,
// so a policy cannot run anything. An operator this version does not know
// is refused when the policy is saved, and a stored policy that still has
// one (an older server, a hand edit) is invalid: in enforced mode an
// invalid policy that covers a call denies it, never skips.
//
//   draft e-mail allowed, sending needs approval
//     { toolPatterns: ["mail.send"], effect: "require_approval" }
//   reading the repository allowed, deleting denied
//     { toolPatterns: ["github.delete_*"], effect: "deny" }
//   payments only to approved recipients, at most 500 each, 2 000 a day
//     { toolPatterns: ["payments.send"], effect: "allow",
//       conditions: [{ path: "recipient", op: "in", value: ["acct_1", "acct_2"] }, { path: "amount", op: "lte", value: 500 }],
//       limits: [{ path: "amount", window: "day", max: 2000, scope: "agent" }] }
//     with a last policy { toolPatterns: ["payments.send"], effect: "deny" } for everything else.
//   at most 50 deletes an hour per agent, each approved by a person
//     { toolPatterns: ["*"], effect: "require_approval",
//       conditions: [{ path: "$action", op: "eq", value: "delete" }],
//       limits: [{ kind: "count", window: "hour", max: 50, scope: "agent" }] }
//
// A limit sums a numeric argument (the default, `path` names it) or, with
// kind "count", counts the calls themselves: each reserves 1, so "at most 50
// an hour" holds under concurrency exactly as an amount does. A count limit
// has no path; an older server reads one as a limit with a bad path, which
// is invalid and so denies in enforced mode rather than skipping it.
// Limits sit on allow and require_approval policies (reserved when the
// approved call runs, a backstop against an approver waving everything
// through); a denied call never runs, so a limit there would mean nothing.
//
// A condition whose path starts with "$" reads a fact about the call rather
// than its arguments (an argument path cannot start with "$", so arguments
// can never pose as one):
//   $action  the action scope the call needs, from the tool risk classifier
//            (agent-authorization/actions.ts): "read", "write" or "delete"
//   $words   the words of the tool's own name, lower case, as the classifier
//            splits them ("sendPayment" → ["send", "payment"])
// so a policy can cover a class of tools (every delete, anything that names
// a payment) without listing each tool. `any_in` holds when any element of
// a list (such as $words) is one of the values.

export const EFFECTS = ["allow", "deny", "require_approval"] as const;
export type PolicyEffect = (typeof EFFECTS)[number];
export const OPS = ["eq", "neq", "in", "not_in", "any_in", "lt", "lte", "gt", "gte", "prefix", "suffix", "contains", "matches", "exists", "absent", "len_lte", "len_gte"] as const;
export type ConditionOp = (typeof OPS)[number];
// SHIELD: gateway rate limits — "minute" makes a count limit a rate limit ("at most 20 calls a minute").
export const WINDOWS = ["minute", "hour", "day", "month"] as const;
export type LimitWindow = (typeof WINDOWS)[number];
export const LIMIT_SCOPES = ["agent", "policy"] as const;
export type LimitScope = (typeof LIMIT_SCOPES)[number];
export const LIMIT_KINDS = ["sum", "count"] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];
/** Facts about the call a condition may read, by "$" path. */
export const FACT_PATHS = ["$action", "$words"] as const;

export type Scalar = string | number | boolean | null;
export type Condition = { path: string; op: ConditionOp; value?: Scalar | Scalar[]; ci?: boolean };
/** Sums a numeric argument. Stored without `kind`, as before count limits existed. */
export type SumLimit = { kind?: "sum"; path: string; window: LimitWindow; max: number; scope: LimitScope };
/** Counts calls: each one reserves 1. */
export type CountLimit = { kind: "count"; window: LimitWindow; max: number; scope: LimitScope };
export type Limit = SumLimit | CountLimit;
export const isCountLimit = (limit: Limit): limit is CountLimit => limit.kind === "count";
/** What the gateway knows about a call besides its arguments: the classified action and the words of the tool's name. */
export type CallFacts = { action: string; words: string[] };

export type ActionPolicy = {
	id: string;
	name: string;
	description: string;
	enabled: boolean;
	priority: number;
	toolPatterns: string[];
	agentIds: string[];
	effect: PolicyEffect;
	conditions: Condition[];
	limits: Limit[];
	approvalChannelIds: string[];
	approvalExpiresMinutes: number;
	createdAt: Date;
	updatedAt: Date;
};
export type ActionPolicyInput = Omit<ActionPolicy, "id" | "createdAt" | "updatedAt">;

export const MAX_POLICIES = 200;
export const MAX_CONDITIONS = 20;
export const MAX_LIMITS = 5;
export const MAX_PATTERNS = 20;
export const MAX_AGENTS = 50;
export const MAX_LIST_VALUES = 200;
const MAX_PATH_SEGMENTS = 8;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PATTERN = /^[A-Za-z0-9_.*:-]{1,128}$/;
const PATH = /^[A-Za-z0-9_-]{1,64}(\[\d{1,4}\])?(\.[A-Za-z0-9_-]{1,64}(\[\d{1,4}\])?)*$/;
const MAX_STRING = 2000;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isScalar = (v: unknown): v is Scalar => v === null || ["string", "number", "boolean"].includes(typeof v);

// ---------------------------------------------------------------- reading arguments

/** The value at "a.b[0].c" in canonical arguments; undefined when the path leads nowhere. */
export function valueAt(args: Record<string, unknown>, path: string): unknown {
	if (!PATH.test(path)) return undefined;
	let at: unknown = args;
	const segments = path.split(".");
	if (segments.length > MAX_PATH_SEGMENTS) return undefined;
	for (const segment of segments) {
		const m = /^([A-Za-z0-9_-]+)(?:\[(\d+)\])?$/.exec(segment);
		if (!m || !isObject(at)) return undefined;
		at = at[m[1]];
		if (m[2] !== undefined) {
			if (!Array.isArray(at)) return undefined;
			at = at[Number(m[2])];
		}
	}
	return at;
}

/** A condition's value: a call fact for a "$" path, otherwise the argument at the path. */
function conditionValue(path: string, args: Record<string, unknown>, facts: CallFacts): unknown {
	if (path === "$action") return facts.action;
	if (path === "$words") return facts.words;
	return valueAt(args, path);
}

// ---------------------------------------------------------------- conditions

const fold = (v: unknown, ci: boolean | undefined) => (ci && typeof v === "string" ? v.toLowerCase() : v);
const same = (a: unknown, b: unknown, ci?: boolean) => fold(a, ci) === fold(b, ci);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/**
 * Whether one condition holds. Strict: a comparison against a value of the
 * wrong type is false, never true — a missing amount is not "below 500".
 */
export function conditionHolds(condition: Condition, args: Record<string, unknown>, facts: CallFacts): boolean {
	const actual = conditionValue(condition.path, args, facts);
	const expected = condition.value;
	const list = Array.isArray(expected) ? expected : [];
	switch (condition.op) {
		case "exists":
			return actual !== undefined && actual !== null;
		case "absent":
			return actual === undefined || actual === null;
		case "eq":
			return isScalar(actual) && same(actual, expected, condition.ci);
		case "neq":
			return isScalar(actual) && !same(actual, expected, condition.ci);
		case "in":
			return isScalar(actual) && list.some((v) => same(actual, v, condition.ci));
		case "not_in":
			return isScalar(actual) && !list.some((v) => same(actual, v, condition.ci));
		case "any_in":
			if (Array.isArray(actual)) return actual.some((a) => isScalar(a) && list.some((v) => same(a, v, condition.ci)));
			return isScalar(actual) && list.some((v) => same(actual, v, condition.ci));
		case "lt":
		case "lte":
		case "gt":
		case "gte": {
			const a = num(actual);
			const b = num(expected);
			if (a === null || b === null) return false;
			return condition.op === "lt" ? a < b : condition.op === "lte" ? a <= b : condition.op === "gt" ? a > b : a >= b;
		}
		case "prefix":
			return typeof actual === "string" && typeof expected === "string" && String(fold(actual, condition.ci)).startsWith(String(fold(expected, condition.ci)));
		case "suffix":
			return typeof actual === "string" && typeof expected === "string" && String(fold(actual, condition.ci)).endsWith(String(fold(expected, condition.ci)));
		case "contains":
			if (Array.isArray(actual)) return actual.some((v) => isScalar(v) && same(v, expected, condition.ci));
			return typeof actual === "string" && typeof expected === "string" && String(fold(actual, condition.ci)).includes(String(fold(expected, condition.ci)));
		case "matches":
			return typeof actual === "string" && typeof expected === "string" && matchesPattern(condition.ci ? expected.toLowerCase() : expected, condition.ci ? actual.toLowerCase() : actual);
		case "len_lte":
		case "len_gte": {
			const len = typeof actual === "string" || Array.isArray(actual) ? actual.length : isObject(actual) ? Object.keys(actual).length : null;
			const b = num(expected);
			if (len === null || b === null) return false;
			return condition.op === "len_lte" ? len <= b : len >= b;
		}
		default:
			return false;
	}
}

// ---------------------------------------------------------------- validation of stored shapes

/** Why a stored condition cannot be evaluated; null when it is well formed. */
export function conditionProblem(raw: unknown): string | null {
	if (!isObject(raw)) return "not an object";
	if (typeof raw.path !== "string" || !(PATH.test(raw.path) || (FACT_PATHS as readonly string[]).includes(raw.path))) return "path";
	if (!(OPS as readonly string[]).includes(String(raw.op))) return `operator ${String(raw.op).slice(0, 20)}`;
	const op = raw.op as ConditionOp;
	if (op === "exists" || op === "absent") return null;
	if (op === "in" || op === "not_in" || op === "any_in") {
		if (!Array.isArray(raw.value) || raw.value.length > MAX_LIST_VALUES || !raw.value.every(isScalar)) return "value list";
		return null;
	}
	if (!isScalar(raw.value)) return "value";
	if (typeof raw.value === "string" && raw.value.length > MAX_STRING) return "value length";
	if (["lt", "lte", "gt", "gte", "len_lte", "len_gte"].includes(op) && num(raw.value) === null) return "numeric value";
	if (["prefix", "suffix", "matches"].includes(op) && typeof raw.value !== "string") return "string value";
	if (op === "matches" && !PATTERN.test(raw.value as string) && !/^[^\u0000-\u001f]{1,200}$/.test(raw.value as string)) return "pattern";
	if (raw.ci !== undefined && typeof raw.ci !== "boolean") return "ci";
	return null;
}

export function limitProblem(raw: unknown): string | null {
	if (!isObject(raw)) return "not an object";
	if (raw.kind !== undefined && !(LIMIT_KINDS as readonly string[]).includes(String(raw.kind))) return `kind ${String(raw.kind).slice(0, 20)}`;
	const counts = raw.kind === "count";
	// A count limit counts calls: a path would suggest it sums something, so it has none.
	if (counts ? raw.path !== undefined : typeof raw.path !== "string" || !PATH.test(raw.path)) return "path";
	if (!(WINDOWS as readonly string[]).includes(String(raw.window))) return "window";
	if (typeof raw.max !== "number" || !Number.isFinite(raw.max) || raw.max < 0) return "max";
	if (counts && !Number.isInteger(raw.max)) return "max";
	if (raw.scope !== undefined && !(LIMIT_SCOPES as readonly string[]).includes(String(raw.scope))) return "scope";
	return null;
}

function stringList(value: unknown, max: number, re: RegExp): string[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value) || value.length > max) return null;
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || !re.test(item.trim())) return null;
		out.push(item.trim());
	}
	return Array.from(new Set(out));
}

/** A policy from a request body: every field checked, anything else ignored. */
export function parseActionPolicy(input: unknown): [string | null, ActionPolicyInput | null] {
	const m = getMessage();
	if (!isObject(input)) return [m.PROTECT_POLICY_INVALID_BODY, null];
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) return [m.PROTECT_POLICY_NAME_REQUIRED, null];
	const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
	const listed = stringList(input.toolPatterns, MAX_PATTERNS, PATTERN);
	const toolPatterns = listed ? Array.from(new Set(listed.map(normalisePattern))) : null;
	if (!toolPatterns || !toolPatterns.length) return [m.PROTECT_POLICY_PATTERNS_INVALID(MAX_PATTERNS), null];
	const agentIds = stringList(input.agentIds, MAX_AGENTS, ID);
	if (!agentIds) return [m.PROTECT_POLICY_AGENTS_INVALID, null];
	if (!(EFFECTS as readonly string[]).includes(String(input.effect))) return [m.PROTECT_POLICY_EFFECT_INVALID, null];
	const effect = input.effect as PolicyEffect;
	const conditions: Condition[] = [];
	if (input.conditions !== undefined) {
		if (!Array.isArray(input.conditions) || input.conditions.length > MAX_CONDITIONS) return [m.PROTECT_POLICY_CONDITIONS_INVALID(MAX_CONDITIONS), null];
		for (const raw of input.conditions) {
			const problem = conditionProblem(raw);
			if (problem) return [m.PROTECT_POLICY_CONDITION_PROBLEM(problem), null];
			const c = raw as Record<string, unknown>;
			const condition: Condition = { path: c.path as string, op: c.op as ConditionOp };
			if (c.value !== undefined) condition.value = c.value as Scalar | Scalar[];
			if (c.ci === true) condition.ci = true;
			conditions.push(condition);
		}
	}
	const limits: Limit[] = [];
	if (input.limits !== undefined) {
		if (!Array.isArray(input.limits) || input.limits.length > MAX_LIMITS) return [m.PROTECT_POLICY_LIMITS_INVALID(MAX_LIMITS), null];
		for (const raw of input.limits) {
			const problem = limitProblem(raw);
			if (problem) return [m.PROTECT_POLICY_LIMIT_PROBLEM(problem), null];
			const l = raw as Record<string, unknown>;
			const window = l.window as LimitWindow;
			const scope = (l.scope as LimitScope) || "agent";
			limits.push(l.kind === "count" ? { kind: "count", window, max: l.max as number, scope } : { path: l.path as string, window, max: l.max as number, scope });
		}
	}
	if (limits.length && effect === "deny") return [m.PROTECT_POLICY_LIMITS_NOT_ON_DENY, null];
	const approvalChannelIds = stringList(input.approvalChannelIds, 5, ID);
	if (!approvalChannelIds) return [m.PROTECT_POLICY_CHANNELS_INVALID, null];
	let approvalExpiresMinutes = 60;
	if (input.approvalExpiresMinutes !== undefined) {
		const v = input.approvalExpiresMinutes;
		if (typeof v !== "number" || !Number.isInteger(v) || v < 5 || v > 7 * 24 * 60) return [m.PROTECT_POLICY_EXPIRY_INVALID, null];
		approvalExpiresMinutes = v;
	}
	let priority = 100;
	if (input.priority !== undefined) {
		if (typeof input.priority !== "number" || !Number.isInteger(input.priority) || input.priority < 0 || input.priority > 10_000) return [m.PROTECT_POLICY_PRIORITY_INVALID, null];
		priority = input.priority;
	}
	if (input.enabled !== undefined && typeof input.enabled !== "boolean") return [m.PROTECT_POLICY_INVALID_BODY, null];
	return [null, { name, description, enabled: input.enabled !== false, priority, toolPatterns, agentIds, effect, conditions, limits, approvalChannelIds, approvalExpiresMinutes }];
}

// ---------------------------------------------------------------- evaluation

export type PolicyVerdict =
	| { kind: "none" }
	| { kind: "allow"; policy: ActionPolicy }
	| { kind: "deny"; policy: ActionPolicy }
	| { kind: "require_approval"; policy: ActionPolicy }
	/** A policy that covers the call but cannot be evaluated: an unknown operator or malformed condition. */
	| { kind: "invalid"; policy: ActionPolicy; problem: string };

/** Whether a policy covers this agent calling this tool, by either of the tool's names. */
export function policyCovers(policy: Pick<ActionPolicy, "enabled" | "agentIds" | "toolPatterns">, agentId: string, tool: string): boolean {
	if (!policy.enabled) return false;
	if (policy.agentIds.length && !policy.agentIds.includes(agentId)) return false;
	const names = Array.from(new Set([tool, copilotToolName(tool)]));
	return policy.toolPatterns.some((p) => names.some((name) => matchesPattern(p, name)));
}

/**
 * Every enabled policy covering this agent calling this tool, by id and last
 * change: what an approval for the call is bound to (approvals/requests.ts),
 * so changing any of them makes an earlier approval stale.
 */
export function coveringPolicyStamp(policies: Pick<ActionPolicy, "id" | "enabled" | "agentIds" | "toolPatterns" | "updatedAt">[], agentId: string, tool: string): string {
	return policies
		.filter((p) => policyCovers(p, agentId, tool))
		.map((p) => `${p.id}@${p.updatedAt.toISOString()}`)
		.sort()
		.join(",");
}

/**
 * The first policy, by priority then age, that covers the call and whose
 * conditions all hold. Pure. A covering policy with a condition that cannot
 * be evaluated answers `invalid` at once: the caller decides (enforced mode
 * denies) rather than falling through to a later, looser policy.
 */
export function evaluatePolicies(policies: ActionPolicy[], agentId: string, tool: string, args: Record<string, unknown>, facts: CallFacts): PolicyVerdict {
	const ordered = [...policies].sort((a, b) => a.priority - b.priority || a.createdAt.getTime() - b.createdAt.getTime());
	for (const policy of ordered) {
		if (!policyCovers(policy, agentId, tool)) continue;
		for (const condition of policy.conditions) {
			const problem = conditionProblem(condition);
			if (problem) return { kind: "invalid", policy, problem };
		}
		for (const limit of policy.limits) {
			const problem = limitProblem(limit);
			if (problem) return { kind: "invalid", policy, problem: `limit ${problem}` };
		}
		if (!policy.conditions.every((c) => conditionHolds(c, args, facts))) continue;
		return { kind: policy.effect, policy };
	}
	return { kind: "none" };
}

// ---------------------------------------------------------------- storage

type Row = {
	id: string;
	name: string;
	description: string;
	enabled: boolean;
	priority: number;
	toolPatterns: string[];
	agentIds: string[];
	effect: string;
	conditions: unknown;
	limits: unknown;
	approvalChannelIds: string[];
	approvalExpiresMinutes: number;
	createdAt: Date;
	updatedAt: Date;
};

export function toActionPolicy(row: Row): ActionPolicy {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		enabled: row.enabled,
		priority: row.priority,
		toolPatterns: row.toolPatterns,
		agentIds: row.agentIds,
		// An effect this version does not know never allows.
		effect: (EFFECTS as readonly string[]).includes(row.effect) ? (row.effect as PolicyEffect) : "deny",
		conditions: Array.isArray(row.conditions) ? (row.conditions as Condition[]) : [{ path: "invalid", op: "__unknown__" as ConditionOp }],
		limits: Array.isArray(row.limits) ? (row.limits as Limit[]) : [],
		approvalChannelIds: row.approvalChannelIds,
		approvalExpiresMinutes: row.approvalExpiresMinutes,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

/** The environment's enabled policies. Throws when they cannot be read: the caller fails closed. */
export async function livePolicies(tenantId: string): Promise<ActionPolicy[]> {
	const rows = await prisma.agentActionPolicy.findMany({ where: { databaseConfigId: tenantId, enabled: true }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
	return rows.map(toActionPolicy);
}

export async function listActionPolicies(tenantId: string): Promise<ActionPolicy[]> {
	const rows = await prisma.agentActionPolicy.findMany({ where: { databaseConfigId: tenantId }, orderBy: [{ priority: "asc" }, { createdAt: "asc" }] });
	return rows.map(toActionPolicy);
}

async function checkReferences(tenantId: string, input: ActionPolicyInput): Promise<void> {
	const m = getMessage();
	if (input.agentIds.length) {
		const count = await prisma.agentIdentity.count({ where: { databaseConfigId: tenantId, id: { in: input.agentIds } } });
		if (count !== input.agentIds.length) throw new AgentGatewayError(m.PROTECT_POLICY_AGENTS_INVALID);
	}
}

export async function createActionPolicy(tenantId: string, userId: string, input: ActionPolicyInput): Promise<ActionPolicy> {
	const m = getMessage();
	if ((await prisma.agentActionPolicy.count({ where: { databaseConfigId: tenantId } })) >= MAX_POLICIES) throw new AgentGatewayError(m.PROTECT_POLICY_LIMIT(MAX_POLICIES), 409);
	await checkReferences(tenantId, input);
	const row = await prisma.agentActionPolicy.create({ data: { ...input, conditions: input.conditions as object[], limits: input.limits as object[], databaseConfigId: tenantId, createdByUserId: userId } });
	return toActionPolicy(row);
}

export async function updateActionPolicy(tenantId: string, id: string, input: ActionPolicyInput): Promise<ActionPolicy> {
	const m = getMessage();
	if (!ID.test(id)) throw new AgentGatewayError(m.PROTECT_POLICY_NOT_FOUND, 404);
	const existing = await prisma.agentActionPolicy.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!existing) throw new AgentGatewayError(m.PROTECT_POLICY_NOT_FOUND, 404);
	await checkReferences(tenantId, input);
	return toActionPolicy(await prisma.agentActionPolicy.update({ where: { id: existing.id }, data: { ...input, conditions: input.conditions as object[], limits: input.limits as object[] } }));
}

export async function deleteActionPolicy(tenantId: string, id: string): Promise<boolean> {
	if (!ID.test(id)) return false;
	const { count } = await prisma.agentActionPolicy.deleteMany({ where: { id, databaseConfigId: tenantId } });
	return count > 0;
}

/** The start of the window a limit counts over, in UTC. */
export function windowStart(window: LimitWindow, now: Date): Date {
	if (window === "minute") return new Date(Math.floor(now.getTime() / 60_000) * 60_000);
	if (window === "hour") return new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000);
	if (window === "day") return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
