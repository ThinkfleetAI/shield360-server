import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { AgentGatewayError } from "../identity";
import { MAX_POLICIES, parseActionPolicy, toActionPolicy, type ActionPolicy, type ActionPolicyInput } from "./policies";

// SHIELD: Shield Protect — the high-risk actions baseline: recommended action
// policies an administrator applies in one step, so a new environment does
// not start with nothing gating what a compromised or confused agent can do.
//
// The pack covers classes of tools, not named tools, through the call facts
// conditions can read (policies.ts): `$action` is the tool risk classifier's
// read / write / delete (agent-authorization/actions.ts: MCP annotations, the
// HTTP method, then DELETE_WORDS and WRITE_WORDS in the name), and `$words`
// the words of the tool's own name as the classifier splits them. Tool name
// patterns alone could not do this: a glob such as "*pay*" cannot tell
// "sendPayment" from "list_payments" or "display", and would have to be
// rewritten for every service. Category policies also require the call not
// to be a read, so listing payments or reading an inbox is never held.
//
//   destructive        every delete-class call needs approval, at most 50
//                      approved an hour per agent
//   money movement     pay, payment, transfer, refund, payout, charge, ...
//   permission change  grant, invite, share, role, permission, member, ...
//   bulk export        export, dump, backup, bulk
//   outbound send      send, email, post, publish, upload, reply, forward, ...
//   writes             every other write-class call runs, at most 200 an
//                      hour per agent
//
// The policies sit at priorities 9000 and up, after the default of 100: an
// administrator's own policies decide first, and the baseline catches what
// they do not. Each has an id derived from the environment and its key, so
// applying the pack again adds only what is missing (a policy the
// administrator deleted comes back; one they edited or disabled is left
// alone), and two applies at once cannot both insert. It never changes or
// removes another policy.
//
// Like every action policy, the pack refuses and holds calls only when the
// environment's mode is enforced (mode.ts); in observe and warn it records in
// the ledger what it would have held or refused.

export const BASELINE_KEYS = ["destructive", "money", "permissions", "export", "outbound", "writes"] as const;
export type BaselineKey = (typeof BASELINE_KEYS)[number];

export const BASELINE_DELETES_PER_HOUR = 50;
export const BASELINE_WRITES_PER_HOUR = 200;
const BASELINE_PRIORITY = 9000;

const notRead = { path: "$action", op: "neq", value: "read" } as const;
const words = (list: string[]) => ({ path: "$words", op: "any_in", value: list }) as const;

/** The pack as request bodies: each goes through the same validation as a policy an administrator writes. */
function baselineBodies(): Record<BaselineKey, Record<string, unknown>> {
	const m = getMessage();
	const base = (key: BaselineKey, index: number) => ({ name: m.PROTECT_BASELINE_NAMES[key], description: m.PROTECT_BASELINE_DESCRIPTIONS[key], toolPatterns: ["*"], priority: BASELINE_PRIORITY + index * 10 });
	return {
		destructive: { ...base("destructive", 0), effect: "require_approval", conditions: [{ path: "$action", op: "eq", value: "delete" }], limits: [{ kind: "count", window: "hour", max: BASELINE_DELETES_PER_HOUR, scope: "agent" }] },
		money: { ...base("money", 1), effect: "require_approval", conditions: [notRead, words(["pay", "payment", "payments", "payout", "payouts", "transfer", "transfers", "refund", "refunds", "charge", "withdraw", "withdrawal", "wire", "remit"])] },
		permissions: { ...base("permissions", 2), effect: "require_approval", conditions: [notRead, words(["grant", "invite", "share", "role", "roles", "permission", "permissions", "collaborator", "collaborators", "member", "members", "acl", "owner", "admin"])] },
		export: { ...base("export", 3), effect: "require_approval", conditions: [notRead, words(["export", "dump", "backup", "bulk"])] },
		outbound: { ...base("outbound", 4), effect: "require_approval", conditions: [notRead, words(["send", "email", "post", "publish", "upload", "reply", "forward", "broadcast", "tweet", "sms"])] },
		writes: { ...base("writes", 5), effect: "allow", conditions: [{ path: "$action", op: "eq", value: "write" }], limits: [{ kind: "count", window: "hour", max: BASELINE_WRITES_PER_HOUR, scope: "agent" }] },
	};
}

/** The pack, validated. A definition that does not validate is a bug here, not a request error. */
export function baselinePolicies(): { key: BaselineKey; input: ActionPolicyInput }[] {
	const bodies = baselineBodies();
	return BASELINE_KEYS.map((key) => {
		const [err, input] = parseActionPolicy(bodies[key]);
		if (err || !input) throw new Error(`baseline policy ${key} does not validate: ${err}`);
		return { key, input };
	});
}

/** The id a baseline policy has in this environment: the same on every apply, distinct across environments. */
export function baselinePolicyId(tenantId: string, key: BaselineKey): string {
	return `bl_${key}_${createHash("sha256").update(`shield360.protect.baseline\u0000${tenantId}`).digest("hex").slice(0, 24)}`;
}

export type BaselineStatus = { total: number; applied: number; policyIds: string[] };

/** Which baseline policies this environment holds, enabled or not. */
export async function baselineStatus(tenantId: string): Promise<BaselineStatus> {
	const ids = BASELINE_KEYS.map((key) => baselinePolicyId(tenantId, key));
	const rows = await prisma.agentActionPolicy.findMany({ where: { databaseConfigId: tenantId, id: { in: ids } }, select: { id: true } });
	return { total: ids.length, applied: rows.length, policyIds: rows.map((r) => r.id) };
}

export type BaselineApplied = { created: ActionPolicy[]; skipped: number };

/** Adds the baseline policies this environment does not hold. Never changes one it does. */
export async function applyBaseline(tenantId: string, userId: string): Promise<BaselineApplied> {
	const m = getMessage();
	const pack = baselinePolicies().map(({ key, input }) => ({ id: baselinePolicyId(tenantId, key), input }));
	const existing = new Set(
		(await prisma.agentActionPolicy.findMany({ where: { databaseConfigId: tenantId, id: { in: pack.map((p) => p.id) } }, select: { id: true } })).map((r) => r.id)
	);
	const missing = pack.filter((p) => !existing.has(p.id));
	if (!missing.length) return { created: [], skipped: pack.length };
	if ((await prisma.agentActionPolicy.count({ where: { databaseConfigId: tenantId } })) + missing.length > MAX_POLICIES) throw new AgentGatewayError(m.PROTECT_POLICY_LIMIT(MAX_POLICIES), 409);
	// The ids are the primary key: a concurrent apply that got there first is skipped, not duplicated.
	await prisma.agentActionPolicy.createMany({
		data: missing.map(({ id, input }) => ({ ...input, id, conditions: input.conditions as object[], limits: input.limits as object[], databaseConfigId: tenantId, createdByUserId: userId })),
		skipDuplicates: true,
	});
	const rows = await prisma.agentActionPolicy.findMany({ where: { databaseConfigId: tenantId, id: { in: missing.map((p) => p.id) } }, orderBy: [{ priority: "asc" }] });
	return { created: rows.map(toActionPolicy), skipped: pack.length - missing.length };
}
