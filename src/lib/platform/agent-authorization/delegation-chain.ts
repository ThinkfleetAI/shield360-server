import { randomUUID } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { resolveDelegator } from "./delegation";
import { parseJws, signJws, signatureValid, signingKeyById, type SigningKey } from "./signing";
import { ACTIONS, type Delegator, type ToolAction } from "./types";

// SHIELD: the person behind an agent, carried through hand-offs. When agent
// A, acting for Jane, hands work to agent B, A asks Shield360 for a
// delegation token addressed to B: a compact JWS (EdDSA, the environment's
// attestation key) naming Jane, the chain so far and the actions B may take
// for her. B presents it in X-Shield360-Delegation; every enforcement point
// checks it and decides with Jane as the person, the token's actions
// intersected with what Jane's role lets an agent do today. Each hop can only
// narrow: a child token's actions are within its parent's, its chain is the
// parent's plus the agent that asked, and it expires no later. A token that
// does not verify is refused, never ignored.

export const DELEGATION_TYPE = "shield360-delegation+jws";
export const DELEGATION_HEADER = "x-shield360-delegation";
export const MAX_DELEGATION_DEPTH = 5;
export const MAX_DELEGATION_TTL_SECONDS = 3600;
const CLOCK_SKEW_SECONDS = 60;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export type ChainHop = { id: string; name: string };

export type DelegationClaims = {
	env: string;
	/** The person: a Shield360 user id when they are a member, else null. */
	sub: string | null;
	/** A one-way reference to a person Shield360 does not know. */
	ref: string | null;
	/** True when the root of the chain proved who the person is. */
	verified: boolean;
	/** The agents that handed the work on, first to last. */
	chain: ChainHop[];
	/** The agent this token is for. */
	aud: string;
	actions: ToolAction[];
	iat: number;
	exp: number;
	jti: string;
};

export class DelegationError extends Error {
	constructor(
		message: string,
		readonly status = 400,
		readonly code = "delegation_invalid"
	) {
		super(message);
		this.name = "DelegationError";
	}
}

export type VerifyResult = { ok: true; claims: DelegationClaims } | { ok: false; reason: "malformed" | "signature" | "environment" | "audience" | "expired" | "chain" };

/** Checks a token presented by an agent. */
export async function verifyDelegation(tenantId: string, token: unknown, presentingAgentId: string, now = new Date()): Promise<VerifyResult> {
	const parsed = parseJws<DelegationClaims>(token, DELEGATION_TYPE);
	if (!parsed.ok) return { ok: false, reason: "malformed" };
	const key = await signingKeyById(parsed.jws.kid);
	if (!key || key.databaseConfigId !== tenantId || !signatureValid(parsed.jws, key.publicKeyPem)) return { ok: false, reason: "signature" };
	const c = parsed.jws.claims;
	if (c.env !== tenantId) return { ok: false, reason: "environment" };
	if (c.aud !== presentingAgentId) return { ok: false, reason: "audience" };
	const t = Math.floor(now.getTime() / 1000);
	if (typeof c.exp !== "number" || typeof c.iat !== "number" || c.exp <= t || c.iat > t + CLOCK_SKEW_SECONDS) return { ok: false, reason: "expired" };
	const chainOk =
		Array.isArray(c.chain) &&
		c.chain.length >= 1 &&
		c.chain.length <= MAX_DELEGATION_DEPTH &&
		c.chain.every((h) => h && typeof h.id === "string" && ID.test(h.id) && typeof h.name === "string") &&
		!c.chain.some((h) => h.id === c.aud) &&
		Array.isArray(c.actions) &&
		c.actions.every((a) => (ACTIONS as readonly string[]).includes(a));
	if (!chainOk) return { ok: false, reason: "chain" };
	return { ok: true, claims: c };
}

/** The person a verified token names, with what their role lets an agent do today. */
export async function delegatorFromClaims(tenantId: string, claims: DelegationClaims): Promise<Delegator> {
	const chain = claims.chain.map((h) => h.name);
	if (claims.sub) {
		const live = await resolveDelegator(tenantId, claims.sub);
		if (live?.userId) {
			return { label: live.label, userId: live.userId, actions: live.actions.filter((a) => claims.actions.includes(a)), verified: claims.verified, chain };
		}
	}
	// A person who left, or one Shield360 never knew: the agent's own grants decide.
	return { label: claims.ref ?? claims.sub ?? "unknown", userId: null, actions: [], verified: false, chain };
}

type MintInput = { parent?: unknown; to?: unknown; actions?: unknown; ttlSeconds?: unknown };
type MintDeps = { key: (tenantId: string) => Promise<SigningKey> };
const liveDeps: MintDeps = {
	key: async (tenantId) => (await import("@/lib/platform/ai-code/attestation")).getAttestationKey(tenantId),
};

/**
 * A token for the next agent. The caller is the agent holding the work: it
 * passes its own token (parent) to hand on, or, to start a chain, the person
 * it acts for comes from its call context (a verified user, else the
 * X-Shield360-On-Behalf-Of header, marked unverified).
 */
export async function mintDelegation(
	caller: { id: string; name: string; tenantId: string },
	input: MintInput,
	root: Delegator | null,
	now = new Date(),
	deps: MintDeps = liveDeps
): Promise<{ token: string; claims: DelegationClaims }> {
	const m = getMessage();
	const tenantId = caller.tenantId;
	let sub: string | null;
	let ref: string | null;
	let verified: boolean;
	let chain: ChainHop[];
	let allowed: ToolAction[];
	let latestExp = Math.floor(now.getTime() / 1000) + MAX_DELEGATION_TTL_SECONDS;
	if (input.parent !== undefined && input.parent !== null) {
		const parent = await verifyDelegation(tenantId, input.parent, caller.id, now);
		if (!parent.ok) throw new DelegationError(m.AGENT_DELEGATION_PARENT_INVALID(parent.reason), 403);
		({ sub, ref, verified } = parent.claims);
		chain = [...parent.claims.chain, { id: caller.id, name: caller.name }];
		allowed = parent.claims.actions;
		latestExp = Math.min(latestExp, parent.claims.exp);
	} else {
		if (!root) throw new DelegationError(m.AGENT_DELEGATION_PERSON_REQUIRED);
		sub = root.userId;
		ref = root.userId ? null : (await import("./delegation")).delegatorRef(root.label);
		verified = !!root.verified && !!root.userId;
		chain = [{ id: caller.id, name: caller.name }];
		// A person Shield360 does not know narrows nothing: the agents' own grants decide.
		allowed = root.userId ? root.actions : [...ACTIONS];
	}
	if (chain.length > MAX_DELEGATION_DEPTH) throw new DelegationError(m.AGENT_DELEGATION_TOO_DEEP(MAX_DELEGATION_DEPTH), 403);

	let actions = allowed;
	if (input.actions !== undefined) {
		if (!Array.isArray(input.actions) || !input.actions.every((a) => (ACTIONS as readonly unknown[]).includes(a))) throw new DelegationError(m.MALFORMED_INPUTS);
		const asked = [...new Set(input.actions as ToolAction[])];
		if (asked.some((a) => !allowed.includes(a))) throw new DelegationError(m.AGENT_DELEGATION_WIDENING, 403, "delegation_widening");
		actions = asked;
	}
	const to = typeof input.to === "string" ? input.to.trim() : "";
	if (!to || to.length > 100) throw new DelegationError(m.AGENT_DELEGATION_TARGET_REQUIRED);
	const target = await prisma.agentIdentity.findFirst({
		where: { databaseConfigId: tenantId, revokedAt: null, OR: [{ id: to }, { name: to }] },
		select: { id: true },
	});
	if (!target) throw new DelegationError(m.AGENT_DELEGATION_TARGET_NOT_FOUND, 404);
	if (target.id === caller.id || chain.some((h) => h.id === target.id)) throw new DelegationError(m.AGENT_DELEGATION_LOOP, 403);

	let ttl = MAX_DELEGATION_TTL_SECONDS;
	if (input.ttlSeconds !== undefined) {
		if (typeof input.ttlSeconds !== "number" || !Number.isInteger(input.ttlSeconds) || input.ttlSeconds < 30 || input.ttlSeconds > MAX_DELEGATION_TTL_SECONDS) throw new DelegationError(m.AGENT_DELEGATION_TTL_INVALID);
		ttl = input.ttlSeconds;
	}
	const iat = Math.floor(now.getTime() / 1000);
	const claims: DelegationClaims = { env: tenantId, sub, ref, verified, chain, aud: target.id, actions, iat, exp: Math.min(iat + ttl, latestExp), jti: randomUUID() };
	if (claims.exp <= iat) throw new DelegationError(m.AGENT_DELEGATION_PARENT_INVALID("expired"), 403);
	return { token: signJws(DELEGATION_TYPE, claims, await deps.key(tenantId)), claims };
}
