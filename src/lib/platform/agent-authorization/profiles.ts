import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { documentSource } from "@/lib/platform/connectors/documents/source";
import { alertKillSwitch } from "./alerts";
import { appendKillRecord, type KillTrigger } from "./kill-record";
import { lockAgent } from "./lock";
import { activeOwnerIds, organisationOfTenant } from "./members";
import { toProfileView } from "./state";
import { ACTIONS, LIMITS, RISK_TIERS, isToolAction, type ProfileView, type RiskTier, type ToolAction } from "./types";

// SHIELD: agent authorization — the policy editor's writes: enrolling an
// agent (owner and purpose required), its models, destinations, spend limits
// and run contexts, tool grants with action scopes and expiry, and the kill
// switch. Every read and write names the environment; an agent, a service or
// an owner of another is refused as not found.

export class AuthorizationError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 = 400) {
		super(message);
	}
}

export type ProfileInput = {
	ownerUserId: string;
	purpose: string;
	riskTier: RiskTier;
	models: string[];
	destinations: string[];
	dailySpendUsd: number | null;
	monthlySpendUsd: number | null;
	environments: string[];
	requireKnownDelegator: boolean;
	elevationAllowed: boolean;
	reviewIntervalDays: number;
};

const MODEL = /^[A-Za-z0-9*][A-Za-z0-9._:/*@-]{0,199}$/;
const HOST = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/;
const ENVIRONMENT = /^(\*|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;

function list(value: unknown, pattern: RegExp, normalise: (s: string) => string, error: string): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AuthorizationError(error);
	const out = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") throw new AuthorizationError(error);
		const v = normalise(item.trim());
		if (!v) continue;
		if (v.length > LIMITS.entry || !pattern.test(v)) throw new AuthorizationError(error);
		out.add(v);
	}
	if (out.size > LIMITS.listEntries) throw new AuthorizationError(error);
	return Array.from(out);
}

function money(value: unknown, error: string): number | null {
	if (value === undefined || value === null || value === "") return null;
	const n = Number(value);
	if (!Number.isFinite(n) || n < 0 || n > LIMITS.maxSpendUsd) throw new AuthorizationError(error);
	return Math.round(n * 100) / 100;
}

/** Reads a profile: owner and purpose required; lists validated; nothing allowed that is not named. */
export function parseProfileInput(body: unknown): ProfileInput {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AuthorizationError(m.MALFORMED_INPUTS);
	const raw = body as Record<string, unknown>;
	const ownerUserId = typeof raw.ownerUserId === "string" ? raw.ownerUserId.trim() : "";
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(ownerUserId)) throw new AuthorizationError(m.AGENT_AUTHZ_OWNER_REQUIRED);
	const purpose = typeof raw.purpose === "string" ? raw.purpose.trim() : "";
	if (purpose.length < 10 || purpose.length > LIMITS.purpose) throw new AuthorizationError(m.AGENT_AUTHZ_PURPOSE_REQUIRED(LIMITS.purpose));
	const riskTier = raw.riskTier === undefined ? "medium" : (RISK_TIERS as readonly string[]).includes(String(raw.riskTier)) ? (raw.riskTier as RiskTier) : null;
	if (!riskTier) throw new AuthorizationError(m.AGENT_AUTHZ_INVALID_RISK);
	const reviewIntervalDays = raw.reviewIntervalDays === undefined ? 90 : Math.floor(Number(raw.reviewIntervalDays));
	if (!Number.isFinite(reviewIntervalDays) || reviewIntervalDays < LIMITS.minReviewDays || reviewIntervalDays > LIMITS.maxReviewDays) {
		throw new AuthorizationError(m.AGENT_AUTHZ_INVALID_REVIEW_INTERVAL(LIMITS.minReviewDays, LIMITS.maxReviewDays));
	}
	return {
		ownerUserId,
		purpose,
		riskTier,
		models: list(raw.models, MODEL, (s) => s.toLowerCase(), m.AGENT_AUTHZ_INVALID_MODELS),
		destinations: list(raw.destinations, HOST, (s) => s.toLowerCase().replace(/\.$/, ""), m.AGENT_AUTHZ_INVALID_DESTINATIONS),
		dailySpendUsd: money(raw.dailySpendUsd, m.AGENT_AUTHZ_INVALID_SPEND),
		monthlySpendUsd: money(raw.monthlySpendUsd, m.AGENT_AUTHZ_INVALID_SPEND),
		environments: list(raw.environments, ENVIRONMENT, (s) => s.toLowerCase(), m.AGENT_AUTHZ_INVALID_ENVIRONMENTS),
		requireKnownDelegator: raw.requireKnownDelegator === true,
		elevationAllowed: raw.elevationAllowed !== false,
		reviewIntervalDays,
	};
}

async function agentIn(tenantId: string, agentId: string) {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true, name: true, revokedAt: true, createdByUserId: true } });
	if (!agent) throw new AuthorizationError(getMessage().AGENT_AUTHZ_AGENT_NOT_FOUND, 404);
	return agent;
}

/** The owner must be a member of the environment's organisation. */
export async function assertOwnerIsMember(tenantId: string, userId: string) {
	// SHIELD: agent identity coverage — an active member: not an Auditor, not deactivated by the identity provider.
	const active = await activeOwnerIds(await organisationOfTenant(tenantId), [userId]);
	if (!active.has(userId)) throw new AuthorizationError(getMessage().AGENT_AUTHZ_OWNER_NOT_MEMBER, 400);
}

/** Enrols an agent, or changes its profile. Returns the profile and which fields changed. */
export async function saveProfile(tenantId: string, agentId: string, input: ProfileInput, userId: string): Promise<{ profile: ProfileView; created: boolean; changed: string[] }> {
	await agentIn(tenantId, agentId);
	await assertOwnerIsMember(tenantId, input.ownerUserId);
	const existing = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId } });
	if (!existing) {
		const row = await prisma.agentAuthorizationProfile.create({ data: { databaseConfigId: tenantId, agentId, ...input, createdByUserId: userId, updatedByUserId: userId } });
		return { profile: toProfileView(row), created: true, changed: Object.keys(input) };
	}
	const changed = (Object.keys(input) as (keyof ProfileInput)[]).filter((k) => JSON.stringify(existing[k]) !== JSON.stringify(input[k]));
	const row = await prisma.agentAuthorizationProfile.update({ where: { id: existing.id }, data: { ...input, updatedByUserId: userId } });
	return { profile: toProfileView(row), created: false, changed };
}

// ---------------------------------------------------------------- tool grants

export type ScopedGrantInput = {
	resourceKind: "tool_resource" | "documents" | "contexts";
	resourceId: string;
	tools: string[];
	/** SHIELD: Shield Protect — every tool of the service, said explicitly. */
	allTools: boolean;
	actions: ToolAction[];
	purpose: string;
	expiresAt: Date | null;
};

export function parseScopedGrant(body: unknown, now = new Date()): ScopedGrantInput {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AuthorizationError(m.MALFORMED_INPUTS);
	const raw = body as Record<string, unknown>;
	const resourceKind = raw.resourceKind === "documents" || raw.resourceKind === "contexts" ? raw.resourceKind : raw.resourceKind === "tool_resource" || raw.resourceKind === undefined ? "tool_resource" : null;
	if (!resourceKind) throw new AuthorizationError(m.AGENT_AUTHZ_GRANT_TARGET);
	const resourceId = typeof raw.resourceId === "string" ? raw.resourceId.trim().slice(0, 64) : "";
	if (!/^(\*|[A-Za-z0-9_-]{1,64})$/.test(resourceId)) throw new AuthorizationError(m.AGENT_AUTHZ_GRANT_TARGET);
	const tools = Array.isArray(raw.tools)
		? Array.from(new Set(raw.tools.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim().slice(0, 200)))).slice(0, 500)
		: [];
	// SHIELD: Shield Protect — every tool is said (allTools: true), never implied by naming none.
	const allTools = resourceKind !== "tool_resource" || raw.allTools === true;
	if (resourceKind === "tool_resource" && !allTools && !tools.length) throw new AuthorizationError(m.AGENT_ACCESS_GRANT_TOOLS_REQUIRED);
	const actions = Array.isArray(raw.actions) ? Array.from(new Set(raw.actions.filter(isToolAction))) : [];
	// Default deny: a grant names the actions it allows.
	if (!actions.length || (Array.isArray(raw.actions) && actions.length !== raw.actions.length)) throw new AuthorizationError(m.AGENT_AUTHZ_INVALID_ACTION);
	const purpose = typeof raw.purpose === "string" ? raw.purpose.trim().slice(0, LIMITS.purpose) : "";
	if (purpose.length < 5) throw new AuthorizationError(m.AGENT_AUTHZ_GRANT_PURPOSE_REQUIRED);
	let expiresAt: Date | null = null;
	if (raw.expiresAt) {
		const date = new Date(String(raw.expiresAt));
		if (Number.isNaN(date.getTime()) || date <= now) throw new AuthorizationError(m.AGENT_AUTHZ_EXPIRY_FUTURE);
		expiresAt = date;
	}
	return { resourceKind, resourceId, tools: allTools ? [] : tools, allTools, actions: ACTIONS.filter((a) => actions.includes(a)), purpose, expiresAt };
}

/** Grants (or re-grants) one service with action scopes, a purpose and an optional expiry. */
export async function saveScopedGrant(tenantId: string, agentId: string, input: ScopedGrantInput, userId: string) {
	const m = getMessage();
	const agent = await agentIn(tenantId, agentId);
	const profile = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId }, select: { killedAt: true } });
	if (profile?.killedAt || agent.revokedAt) throw new AuthorizationError(m.AGENT_AUTHZ_REASONS.kill_switch, 409);
	if (input.resourceKind === "tool_resource") {
		const resource = await prisma.toolResource.findFirst({ where: { id: input.resourceId, databaseConfigId: tenantId }, select: { id: true } });
		if (!resource) throw new AuthorizationError(m.AGENT_AUTHZ_GRANT_TARGET, 404);
	}
	if (input.resourceKind === "documents" && !(await documentSource(tenantId, input.resourceId))) throw new AuthorizationError(m.AGENT_AUTHZ_GRANT_TARGET, 404);
	// Documents and contexts are read-only sources.
	const actions = input.resourceKind === "tool_resource" ? input.actions : (["read"] as ToolAction[]);
	return prisma.agentGrant.upsert({
		where: { agentId_resourceKind_resourceId: { agentId, resourceKind: input.resourceKind, resourceId: input.resourceId } },
		create: { databaseConfigId: tenantId, agentId, resourceKind: input.resourceKind, resourceId: input.resourceId, tools: input.tools, allTools: input.allTools, actions, purpose: input.purpose, expiresAt: input.expiresAt, createdByUserId: userId },
		update: { tools: input.tools, allTools: input.allTools, actions, purpose: input.purpose, expiresAt: input.expiresAt, elevationId: null },
	});
}

export async function removeGrant(tenantId: string, agentId: string, grantId: string): Promise<boolean> {
	const { count } = await prisma.agentGrant.deleteMany({ where: { id: grantId, agentId, databaseConfigId: tenantId } });
	return count > 0;
}

// ---------------------------------------------------------------- kill switch

/**
 * Revokes everything an agent holds, at once: its token (the gateway refuses
 * it on the next call, on every pod), every tool grant (expired now, kept for
 * the record), every data authorization (disabled), every approved elevation
 * (lapsed now) and every open one (cancelled). Undone only deliberately:
 * reinstating clears the switch but gives nothing back; a new token and new
 * grants are needed.
 *
 * Taken under the agent's lock (lock.ts), so an elevation being approved at
 * the same moment either sees the switch or is revoked by it. An agent that
 * was never enrolled gets a profile recording the switch (its creator as
 * owner), so the switch holds for it too: nothing short of reinstating it
 * clears it, not even a new token.
 */
export async function killAgent(tenantId: string, agentId: string, userId: string, reason: string, now = new Date(), options: { trigger?: KillTrigger; automatic?: boolean } = {}) {
	const m = getMessage();
	const agent = await agentIn(tenantId, agentId);
	const text = reason.trim().slice(0, LIMITS.reason);
	if (text.length < 5) throw new AuthorizationError(m.AGENT_AUTHZ_KILL_REASON_REQUIRED);
	const result = await prisma.$transaction(async (tx) => {
		await lockAgent(tx, agentId);
		await tx.agentIdentity.updateMany({ where: { id: agentId, databaseConfigId: tenantId }, data: { revokedAt: now } });
		const grants = await tx.agentGrant.updateMany({
			where: { agentId, databaseConfigId: tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
			data: { expiresAt: now },
		});
		const data = await tx.dataAuthorization.updateMany({ where: { agentId, databaseConfigId: tenantId, enabled: true }, data: { enabled: false } });
		await tx.agentElevationRequest.updateMany({ where: { agentId, databaseConfigId: tenantId, status: "submitted" }, data: { status: "cancelled", decidedAt: now } });
		await tx.agentElevationRequest.updateMany({ where: { agentId, databaseConfigId: tenantId, status: "approved", grantExpiresAt: { gt: now } }, data: { grantExpiresAt: now } });
		// SHIELD: agent mandates — people's authority to pay ends too, and does not come back with a reinstatement.
		const mandates = await tx.agentMandate.updateMany({ where: { agentId, databaseConfigId: tenantId, revokedAt: null }, data: { revokedAt: now, revokedByUserId: userId } });
		// SHIELD: agent model keys — Edge stops accepting them on its next read, and they do not come back with a reinstatement.
		const modelKeys = await tx.agentModelKey.updateMany({ where: { agentId, databaseConfigId: tenantId, revokedAt: null }, data: { revokedAt: now, revokedByUserId: userId, revokeReason: text } });
		await tx.agentMandatePayment.updateMany({ where: { agentId, databaseConfigId: tenantId, status: { in: ["pending", "approved"] } }, data: { status: "lapsed", decidedAt: now } });
		const killed = { killedAt: now, killedByUserId: userId, killReason: text };
		const { count } = await tx.agentAuthorizationProfile.updateMany({ where: { agentId, databaseConfigId: tenantId }, data: killed });
		if (!count) {
			await tx.agentAuthorizationProfile.create({
				data: {
					databaseConfigId: tenantId,
					agentId,
					ownerUserId: agent.createdByUserId || userId,
					purpose: m.AGENT_AUTHZ_KILLED_UNENROLLED_PURPOSE,
					// Nothing allowed: no models, destinations, spend, run contexts or elevation.
					models: [],
					destinations: [],
					dailySpendUsd: null,
					monthlySpendUsd: null,
					environments: [],
					elevationAllowed: false,
					...killed,
					createdByUserId: userId,
					updatedByUserId: userId,
				},
			});
		}
		return { grants: grants.count, dataAuthorizations: data.count, mandates: mandates.count, modelKeys: modelKeys.count };
	});
	// SHIELD: the kill switch's signed, chained record (kill-record.ts).
	await appendKillRecord(tenantId, { agent, action: "kill", trigger: options.trigger ?? "manual", reason: text, actorUserId: options.automatic ? null : userId, revoked: result }, now);
	await alertKillSwitch(tenantId, agent, result);
	return { agent: { id: agent.id, name: agent.name }, revoked: result };
}

/** Clears the kill switch. Nothing comes back: the token stays revoked until rotated, the grants until granted again. */
export async function reinstateAgent(tenantId: string, agentId: string, userId: string, now = new Date()): Promise<boolean> {
	const agent = await agentIn(tenantId, agentId);
	const { count } = await prisma.agentAuthorizationProfile.updateMany({
		where: { agentId, databaseConfigId: tenantId, killedAt: { not: null } },
		data: { killedAt: null, killedByUserId: null, killReason: "", updatedByUserId: userId },
	});
	// SHIELD: the kill switch's record — the restart is recorded too.
	if (count > 0) await appendKillRecord(tenantId, { agent, action: "reinstate", trigger: "manual", reason: "", actorUserId: userId }, now);
	return count > 0;
}
