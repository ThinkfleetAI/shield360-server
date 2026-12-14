import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { consoleLog } from "@/utils/log";
import { parseJws, signJws, signatureValid, signingKeyById, type SigningKey } from "./signing";

// SHIELD: the kill switch's record. Every stop and restart of an agent,
// manual or automatic, is one row chained per environment: its hash covers
// the previous row's hash and its own claims, and the claims are signed as a
// compact JWS (EdDSA) under the environment's attestation key. An examiner
// checks the chain with no access to Shield360's database: recompute each
// hash, check each link and each signature against the published key.

export const KILL_RECORD_TYPE = "shield360-agent-kill+jws";
// SHIELD: AI Defense — rogue_score: automatic containment pulled the switch (settings.agentKill).
// SHIELD: Defend traps — trap_hit: an agent called a fake MCP tool or used a fake credential, with automatic containment on.
export const KILL_TRIGGERS = ["manual", "spend_burn", "refusal_burst", "drift", "rogue_score", "trap_hit"] as const;
export type KillTrigger = (typeof KILL_TRIGGERS)[number];
const GENESIS = "0".repeat(64);
const MAX_CHAIN = 10_000;

export type KillClaims = {
	env: string;
	seq: number;
	prev: string;
	action: "kill" | "reinstate";
	trigger: KillTrigger;
	agent: { id: string; name: string };
	reason: string;
	/** The person, or null when Shield360 stopped the agent by itself. */
	actor: string | null;
	revoked: Record<string, number>;
	at: string;
};

/** The claims in a fixed key order, so the hash is reproducible from the JWS. */
export function canonicalClaims(c: KillClaims): string {
	const revoked = Object.fromEntries(Object.keys(c.revoked).sort().map((k) => [k, c.revoked[k]]));
	return JSON.stringify({ env: c.env, seq: c.seq, prev: c.prev, action: c.action, trigger: c.trigger, agent: { id: c.agent.id, name: c.agent.name }, reason: c.reason, actor: c.actor, revoked, at: c.at });
}

export const recordHash = (c: KillClaims) => createHash("sha256").update(`${c.prev}\n${canonicalClaims(c)}`).digest("hex");

export type KillRecordInput = {
	agent: { id: string; name: string };
	action: "kill" | "reinstate";
	trigger: KillTrigger;
	reason: string;
	actorUserId: string | null;
	revoked?: Record<string, number>;
};

type Deps = { key: (tenantId: string) => Promise<SigningKey> };
const liveDeps: Deps = { key: getAttestationKey };

/**
 * Appends a record. Two writers racing for the same sequence number: the
 * second retries on the new end of the chain. A failure is logged and
 * answers null; it never undoes the stop or restart itself.
 */
export async function appendKillRecord(tenantId: string, input: KillRecordInput, now = new Date(), deps: Deps = liveDeps): Promise<string | null> {
	try {
		const key = await deps.key(tenantId);
		for (let attempt = 0; attempt < 3; attempt++) {
			const last = await prisma.agentKillRecord.findFirst({ where: { databaseConfigId: tenantId }, orderBy: { seq: "desc" }, select: { seq: true, hash: true } });
			const claims: KillClaims = {
				env: tenantId,
				seq: (last?.seq ?? 0) + 1,
				prev: last?.hash ?? GENESIS,
				action: input.action,
				trigger: input.trigger,
				agent: { id: input.agent.id, name: input.agent.name.slice(0, 100) },
				reason: input.reason.slice(0, 500),
				actor: input.actorUserId,
				revoked: input.revoked ?? {},
				at: now.toISOString(),
			};
			const hash = recordHash(claims);
			try {
				const row = await prisma.agentKillRecord.create({
					data: {
						databaseConfigId: tenantId,
						agentId: claims.agent.id,
						agentName: claims.agent.name,
						action: claims.action,
						trigger: claims.trigger,
						reason: claims.reason,
						actorUserId: claims.actor,
						revoked: claims.revoked,
						seq: claims.seq,
						prevHash: claims.prev,
						hash,
						jws: signJws(KILL_RECORD_TYPE, { ...claims, hash }, key),
						createdAt: now,
					},
					select: { id: true },
				});
				return row.id;
			} catch (error) {
				if ((error as { code?: string }).code !== "P2002") throw error;
			}
		}
		throw new Error("the chain kept moving");
	} catch (error) {
		consoleLog(`Kill switch record not written: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		return null;
	}
}

export type VerifiedRecord = {
	id: string;
	seq: number;
	agentId: string;
	agentName: string;
	action: string;
	trigger: string;
	reason: string;
	actorUserId: string | null;
	revoked: Record<string, number>;
	hash: string;
	prevHash: string;
	jws: string;
	createdAt: string;
	/** The hash is the claims' and the previous row's; the link and number follow on; the signature is the environment's key. */
	checks: { hash: boolean; link: boolean; signature: boolean };
};

type Row = { id: string; seq: number; agentId: string; agentName: string; action: string; trigger: string; reason: string; actorUserId: string | null; revoked: unknown; prevHash: string; hash: string; jws: string; createdAt: Date };

/** Checks one record's claims against its JWS and the key that signed it. */
async function checkRow(tenantId: string, row: Row, previous: Row | null, keys: Map<string, string | null>): Promise<VerifiedRecord["checks"]> {
	const parsed = parseJws<KillClaims & { hash?: string }>(row.jws, KILL_RECORD_TYPE);
	if (!parsed.ok) return { hash: false, link: false, signature: false };
	const claims = parsed.jws.claims;
	let pem = keys.get(parsed.jws.kid);
	if (pem === undefined) {
		const key = await signingKeyById(parsed.jws.kid);
		pem = key && key.databaseConfigId === tenantId ? key.publicKeyPem : null;
		keys.set(parsed.jws.kid, pem);
	}
	const signature = !!pem && signatureValid(parsed.jws, pem);
	// The row must say what its signed claims say, and the hash must be theirs.
	const matches =
		claims.env === tenantId &&
		claims.seq === row.seq &&
		claims.prev === row.prevHash &&
		claims.agent?.id === row.agentId &&
		claims.action === row.action &&
		claims.trigger === row.trigger &&
		claims.reason === row.reason &&
		(claims.actor ?? null) === row.actorUserId &&
		claims.hash === row.hash;
	const hash = matches && recordHash(claims) === row.hash;
	const link = previous ? row.seq === previous.seq + 1 && row.prevHash === previous.hash : row.seq === 1 && row.prevHash === GENESIS;
	return { hash, link, signature };
}

/** The environment's records, each checked against the chain; one agent's when named. Newest first. */
export async function killRecords(tenantId: string, agentId?: string): Promise<{ records: VerifiedRecord[]; chainIntact: boolean; total: number }> {
	const rows = (await prisma.agentKillRecord.findMany({ where: { databaseConfigId: tenantId }, orderBy: { seq: "asc" }, take: MAX_CHAIN })) as Row[];
	const keys = new Map<string, string | null>();
	const out: VerifiedRecord[] = [];
	let intact = true;
	let previous: Row | null = null;
	for (const row of rows) {
		const checks = await checkRow(tenantId, row, previous, keys);
		if (!checks.hash || !checks.link || !checks.signature) intact = false;
		previous = row;
		if (agentId && row.agentId !== agentId) continue;
		out.push({
			id: row.id,
			seq: row.seq,
			agentId: row.agentId,
			agentName: row.agentName,
			action: row.action,
			trigger: row.trigger,
			reason: row.reason,
			actorUserId: row.actorUserId,
			revoked: (row.revoked && typeof row.revoked === "object" ? row.revoked : {}) as Record<string, number>,
			hash: row.hash,
			prevHash: row.prevHash,
			jws: row.jws,
			createdAt: row.createdAt.toISOString(),
			checks,
		});
	}
	return { records: out.reverse(), chainIntact: intact, total: rows.length };
}

/** What an examiner takes away: every record of the environment, the JWS of each and the public keys. */
export async function killRecordExport(tenantId: string, now = new Date()) {
	const { records, chainIntact, total } = await killRecords(tenantId);
	const kids = new Set<string>();
	for (const r of records) {
		const parsed = parseJws(r.jws, KILL_RECORD_TYPE);
		if (parsed.ok) kids.add(parsed.jws.kid);
	}
	const keys: Record<string, string> = {};
	for (const kid of kids) {
		const key = await signingKeyById(kid);
		if (key && key.databaseConfigId === tenantId) keys[kid] = key.publicKeyPem;
	}
	return {
		format: "shield360.agent-kill-record.v1",
		environment: tenantId,
		exportedAt: now.toISOString(),
		chainIntact,
		total,
		howToVerify:
			"For each record in seq order: decode the JWS claims, check the EdDSA signature with keys[kid], recompute sha256(prev + '\\n' + JSON of the claims without hash, keys in the order env, seq, prev, action, trigger, agent{id,name}, reason, actor, revoked (keys sorted), at), compare it with hash, and check prev equals the previous record's hash (64 zeros for seq 1).",
		keys,
		records: records.reverse().map((r) => ({ seq: r.seq, hash: r.hash, prev: r.prevHash, jws: r.jws, checks: r.checks })),
	};
}
