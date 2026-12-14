import prisma from "@/lib/prisma";

// SHIELD: agent authorization — one lock per agent, for the rest of a
// transaction. Everything that must not interleave for one agent takes it:
//
//   a model call's spend check and its record (enforce.ts): two calls at once
//     cannot both fit under a limit only one of them fits under
//   the kill switch (profiles.ts killAgent)
//   approving an elevation and creating its grant (elevation.ts): an approval
//     racing the kill switch sees the switch, or the switch sees the grant
//
// A transaction-scoped Postgres advisory lock: released on commit or rollback.

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function lockAgent(tx: Tx, agentId: string): Promise<void> {
	const key = `shield360.agent-authorization.${agentId}`;
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}

/**
 * One lock per Protect action policy, for a limit shared by every agent the
 * policy covers (scope "policy"): the agent's own lock does not stop two
 * agents reserving at once. Always taken after lockAgent, never before, so
 * the two cannot deadlock.
 */
export async function lockPolicy(tx: Tx, policyId: string): Promise<void> {
	const key = `shield360.agent-gateway.policy.${policyId}`;
	await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}
