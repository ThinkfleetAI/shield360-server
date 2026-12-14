import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { DEFAULT_INBOUND_POLICY, INBOUND_LIMITS, INBOUND_MODES, MIN_ASSURANCE_LEVELS, type InboundMode, type InboundPolicy, type MinAssurance } from "./types";

// SHIELD: inbound agents — the receiver policy of one environment (project
// database config). Read by the console and, with the environment's API key,
// by the SDK verifiers; changed only from the console. An environment with
// no stored policy has the defaults.

const OPERATOR_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** An operator entry as stored: a verified domain (lower case) or an organisation id; null when it is neither. */
export function normaliseOperator(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim();
	if (!v) return null;
	if (v.includes(".")) {
		const d = v.toLowerCase();
		return DOMAIN.test(d) ? d : null;
	}
	return OPERATOR_ID.test(v) ? v : null;
}

export type PolicyParse = { ok: true; policy: InboundPolicy } | { ok: false; error: string };

const KEYS = ["mode", "requireAgent", "operators", "requireOnBehalfOf", "online", "minAssurance"] as const;

/**
 * Reads a whole policy from a request body. Every field is required except
 * minAssurance, which is "none" when left out; anything else is refused.
 */
export function parsePolicyInput(body: unknown): PolicyParse {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	const input = body as Record<string, unknown>;
	if (Object.keys(input).some((k) => !(KEYS as readonly string[]).includes(k))) return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	if (!(INBOUND_MODES as readonly unknown[]).includes(input.mode)) return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	for (const key of ["requireAgent", "requireOnBehalfOf", "online"] as const) {
		if (typeof input[key] !== "boolean") return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	}
	if (input.minAssurance !== undefined && !(MIN_ASSURANCE_LEVELS as readonly unknown[]).includes(input.minAssurance)) return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	if (!Array.isArray(input.operators)) return { ok: false, error: m.INBOUND_AGENTS_POLICY_INVALID };
	if (input.operators.length > INBOUND_LIMITS.operators) return { ok: false, error: m.INBOUND_AGENTS_OPERATORS_TOO_MANY(INBOUND_LIMITS.operators) };
	const operators: string[] = [];
	for (const raw of input.operators) {
		const op = normaliseOperator(raw);
		if (!op) return { ok: false, error: m.INBOUND_AGENTS_OPERATOR_INVALID(typeof raw === "string" ? raw.slice(0, 80) : "") };
		if (!operators.includes(op)) operators.push(op);
	}
	return {
		ok: true,
		policy: {
			mode: input.mode as InboundMode,
			requireAgent: input.requireAgent as boolean,
			operators,
			requireOnBehalfOf: input.requireOnBehalfOf as boolean,
			online: input.online as boolean,
			minAssurance: (input.minAssurance as MinAssurance | undefined) ?? "none",
		},
	};
}

type PolicyRow = { mode: string; requireAgent: boolean; operators: string[]; requireOnBehalfOf: boolean; online: boolean; minAssurance?: string; updatedAt?: Date; updatedByUserId?: string | null };

/** A stored row as the policy shape; a value the code no longer knows reads as the default. */
export function toPolicy(row: PolicyRow | null | undefined): InboundPolicy {
	if (!row) return { ...DEFAULT_INBOUND_POLICY, operators: [] };
	return {
		mode: (INBOUND_MODES as readonly string[]).includes(row.mode) ? (row.mode as InboundMode) : DEFAULT_INBOUND_POLICY.mode,
		requireAgent: !!row.requireAgent,
		operators: Array.isArray(row.operators) ? row.operators.filter((o) => typeof o === "string") : [],
		requireOnBehalfOf: !!row.requireOnBehalfOf,
		online: !!row.online,
		minAssurance: (MIN_ASSURANCE_LEVELS as readonly string[]).includes(row.minAssurance ?? "") ? (row.minAssurance as MinAssurance) : DEFAULT_INBOUND_POLICY.minAssurance,
	};
}

export type StoredPolicy = { policy: InboundPolicy; updatedAt: string | null; updatedByUserId: string | null };

/** This environment's policy, or the defaults when none is stored. */
export async function getInboundPolicy(tenantId: string): Promise<StoredPolicy> {
	const row = await prisma.inboundAgentPolicy.findUnique({ where: { databaseConfigId: tenantId } });
	return { policy: toPolicy(row), updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null, updatedByUserId: row?.updatedByUserId ?? null };
}

/** Replaces this environment's policy and returns what it was before. */
export async function saveInboundPolicy(tenantId: string, policy: InboundPolicy, userId: string | null): Promise<{ before: InboundPolicy; after: InboundPolicy }> {
	const before = (await getInboundPolicy(tenantId)).policy;
	const data = { ...policy, updatedByUserId: userId };
	const row = await prisma.inboundAgentPolicy.upsert({
		where: { databaseConfigId: tenantId },
		create: { databaseConfigId: tenantId, ...data },
		update: data,
	});
	return { before, after: toPolicy(row) };
}
