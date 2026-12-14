import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { allowListed, protectionOf } from "@/lib/platform/response-rules/decide";
// SHIELD: fast delivery — a change here is checked for again at once on this server.
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";
import {
	ACTIVE_OUTCOMES,
	canonical,
	RESPONSE_DEFAULTS,
	RESPONSE_LIMITS,
	type ActionOp,
	type AiAction,
	type AllowEntryView,
	type ResponseActionView,
	type ResponseRuleInput,
	type ResponseRuleView,
	type ResponseSettingsView,
	type StoredVerdict,
} from "@/lib/platform/response-rules/shared";

// SHIELD: response rules — storage. Every read and write names the
// environment (databaseConfigId) the route resolved for the caller, so an id
// of another environment's rule, entry or action is simply not found.

export type Environment = { databaseConfigId: string; projectId: string; organisationId: string };

/** The environment's project and organisation, or null. */
export async function environmentOf(databaseConfigId: string): Promise<Environment | null> {
	const row = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { id: true, projectId: true, project: { select: { organisationId: true } } } });
	if (!row?.projectId || !row.project?.organisationId) return null;
	return { databaseConfigId: row.id, projectId: row.projectId, organisationId: row.project.organisationId };
}

// ------------------------------------------------------------ settings

export async function getResponseSettings(organisationId: string): Promise<ResponseSettingsView> {
	const row = await prisma.responseSettings.findUnique({ where: { organisationId } });
	if (!row) return { aiAutoBlock: false, aiThreshold: RESPONSE_DEFAULTS.aiThreshold, aiActions: [...RESPONSE_DEFAULTS.aiActions], updatedAt: null };
	return { aiAutoBlock: row.aiAutoBlock, aiThreshold: row.aiThreshold, aiActions: row.aiActions.filter((a): a is AiAction => a === "block" || a === "challenge"), updatedAt: row.updatedAt.toISOString() };
}

export async function saveResponseSettings(organisationId: string, userId: string, s: Omit<ResponseSettingsView, "updatedAt">): Promise<ResponseSettingsView> {
	await prisma.responseSettings.upsert({
		where: { organisationId },
		create: { organisationId, aiAutoBlock: s.aiAutoBlock, aiThreshold: s.aiThreshold, aiActions: s.aiActions, updatedByUserId: userId },
		update: { aiAutoBlock: s.aiAutoBlock, aiThreshold: s.aiThreshold, aiActions: s.aiActions, updatedByUserId: userId },
	});
	return getResponseSettings(organisationId);
}

// ------------------------------------------------------------ rules

type RuleRow = Awaited<ReturnType<typeof prisma.responseRule.findFirstOrThrow>>;

export const toRuleView = (r: RuleRow): ResponseRuleView => ({
	id: r.id,
	name: r.name,
	enabled: r.enabled,
	mode: r.mode as ResponseRuleView["mode"],
	trigger: r.trigger as ResponseRuleView["trigger"],
	groupBy: r.groupBy as ResponseRuleView["groupBy"],
	threshold: r.threshold,
	windowSeconds: r.windowSeconds,
	action: r.action as ResponseRuleView["action"],
	blockTtlMinutes: r.blockTtlMinutes,
	cooldownMinutes: r.cooldownMinutes,
	requireApproval: r.requireApproval,
	filter: r.filter ?? [],
	lastFiredAt: r.lastFiredAt?.toISOString() ?? null,
	updatedAt: r.updatedAt.toISOString(),
});

export async function listRules(databaseConfigId: string): Promise<ResponseRuleView[]> {
	const rows = await prisma.responseRule.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "asc" }, take: RESPONSE_LIMITS.rulesPerEnvironment });
	return rows.map(toRuleView);
}

export async function createRule(env: Environment, userId: string, input: ResponseRuleInput): Promise<ResponseRuleView | "full"> {
	const count = await prisma.responseRule.count({ where: { databaseConfigId: env.databaseConfigId } });
	if (count >= RESPONSE_LIMITS.rulesPerEnvironment) return "full";
	const row = await prisma.responseRule.create({ data: { ...input, ...env, createdByUserId: userId, updatedByUserId: userId } });
	return toRuleView(row);
}

export async function updateRule(databaseConfigId: string, id: string, userId: string, input: ResponseRuleInput): Promise<ResponseRuleView | null> {
	// SHIELD: one rules engine — written only under the rollback flag; cleared imported_at moves it again once unset.
	const { count } = await prisma.responseRule.updateMany({ where: { id, databaseConfigId }, data: { ...input, updatedByUserId: userId, importedAt: null } });
	if (!count) return null;
	const row = await prisma.responseRule.findFirst({ where: { id, databaseConfigId } });
	return row ? toRuleView(row) : null;
}

export async function deleteRule(databaseConfigId: string, id: string): Promise<boolean> {
	const { count } = await prisma.responseRule.deleteMany({ where: { id, databaseConfigId } });
	return count > 0;
}

// ------------------------------------------------------------ allow list

export async function listAllow(databaseConfigId: string): Promise<AllowEntryView[]> {
	const rows = await prisma.responseAllowEntry.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "asc" }, take: RESPONSE_LIMITS.allowEntries });
	return rows.map((r) => ({ id: r.id, value: r.value, note: r.note, createdAt: r.createdAt.toISOString() }));
}

/** Adds an entry. Active challenges and blocks it covers end at once: the allow list wins. */
export async function addAllow(databaseConfigId: string, userId: string, value: string, note: string | null, now = new Date()): Promise<AllowEntryView | "full"> {
	const existing = await prisma.responseAllowEntry.findUnique({ where: { databaseConfigId_value: { databaseConfigId, value } }, select: { id: true } });
	if (!existing && (await prisma.responseAllowEntry.count({ where: { databaseConfigId } })) >= RESPONSE_LIMITS.allowEntries) return "full";
	const row = await prisma.responseAllowEntry.upsert({
		where: { databaseConfigId_value: { databaseConfigId, value } },
		create: { databaseConfigId, value, note, createdByUserId: userId },
		update: { note },
	});
	const active = await prisma.responseAction.findMany({
		where: { databaseConfigId, outcome: { in: [...ACTIVE_OUTCOMES, "pending_approval"] }, targetKind: "client_ip" },
		select: { id: true, target: true },
		take: 2000,
	});
	const ended = active.filter((a) => allowListed("client_ip", a.target, [value])).map((a) => a.id);
	if (ended.length) {
		await prisma.responseAction.updateMany({ where: { id: { in: ended }, databaseConfigId }, data: { outcome: "undone", reason: "allow_listed", undoneAt: now, undoneByUserId: userId } });
	invalidateDelivery(databaseConfigId);
	}
	return { id: row.id, value: row.value, note: row.note, createdAt: row.createdAt.toISOString() };
}

export async function removeAllow(databaseConfigId: string, id: string): Promise<string | null> {
	const row = await prisma.responseAllowEntry.findFirst({ where: { id, databaseConfigId }, select: { id: true, value: true } });
	if (!row) return null;
	await prisma.responseAllowEntry.deleteMany({ where: { id: row.id, databaseConfigId } });
	return row.value;
}

// ------------------------------------------------------------ actions

type ActionRow = Awaited<ReturnType<typeof prisma.responseAction.findFirstOrThrow>>;

const numbers = (v: unknown): Record<string, number> => {
	if (!v || typeof v !== "object" || Array.isArray(v)) return {};
	return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, n]) => typeof n === "number")) as Record<string, number>;
};

export function toActionView(r: ActionRow, now = new Date()): ResponseActionView {
	const active = ACTIVE_OUTCOMES.includes(r.outcome as ResponseActionView["outcome"]);
	// A challenge or block past its TTL reads as expired before the sweep records it.
	const outcome = active && r.expiresAt && r.expiresAt <= now ? "expired" : (r.outcome as ResponseActionView["outcome"]);
	return {
		id: r.id,
		ruleId: r.ruleId,
		ruleName: r.ruleName,
		targetKind: r.targetKind as ResponseActionView["targetKind"],
		target: r.target,
		trigger: r.trigger as ResponseActionView["trigger"],
		observed: r.observed,
		threshold: r.threshold,
		windowSeconds: r.windowSeconds,
		summary: numbers(r.summary),
		intended: r.intended as ResponseActionView["intended"],
		mode: r.mode as ResponseActionView["mode"],
		outcome,
		reason: r.reason,
		decidedBy: r.decidedBy as ResponseActionView["decidedBy"],
		aiVerdict: (r.aiVerdict as StoredVerdict | null) ?? null,
		expiresAt: r.expiresAt?.toISOString() ?? null,
		undoneAt: r.undoneAt?.toISOString() ?? null,
		createdAt: r.createdAt.toISOString(),
	};
}

export async function listActions(databaseConfigId: string, limit = 100, now = new Date()): Promise<ResponseActionView[]> {
	const rows = await prisma.responseAction.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "desc" }, take: Math.min(Math.max(limit, 1), 200) });
	return rows.map((r) => toActionView(r, now));
}

export type ActionResult = { ok: true; action: ResponseActionView } | { ok: false; reason: "not_found" | "conflict" | "caller_address" | "allow_listed" | "protected" };

/**
 * Undo (an active challenge or block ends now), approve (a pending action
 * takes effect for its TTL) or reject (a pending action is dropped). Each is
 * one conditional update, so two people acting at once cannot both win. An
 * approval never acts on the approver's own address, an allow-listed one, or
 * one the automatic rules may not touch.
 */
export async function actOn(
	env: Environment,
	id: string,
	op: ActionOp,
	userId: string,
	callerAddress: string | null,
	now = new Date()
): Promise<ActionResult> {
	const row = await prisma.responseAction.findFirst({ where: { id, databaseConfigId: env.databaseConfigId } });
	if (!row) return { ok: false, reason: "not_found" };
	const where = { id: row.id, databaseConfigId: env.databaseConfigId };
	let data: Prisma.ResponseActionUpdateManyMutationInput;
	let from: string[];
	if (op === "undo") {
		from = [...ACTIVE_OUTCOMES];
		data = { outcome: "undone", undoneAt: now, undoneByUserId: userId };
	} else if (op === "reject") {
		from = ["pending_approval"];
		data = { outcome: "rejected", decidedByUserId: userId };
	} else {
		from = ["pending_approval"];
		if (row.targetKind !== "client_ip") return { ok: false, reason: "protected" };
		if (callerAddress && !blockRefusal(callerAddress) && protectionOf(row.target, new Set([canonical(callerAddress)])) === "console_address") return { ok: false, reason: "caller_address" };
		const guard = await guardFor(env, now);
		if (allowListed("client_ip", row.target, guard.allow)) return { ok: false, reason: "allow_listed" };
		if (protectionOf(row.target, guard.protectedAddresses)) return { ok: false, reason: "protected" };
		data = {
			outcome: row.intended === "block" ? "blocked" : "challenged",
			decidedBy: "person",
			decidedByUserId: userId,
			expiresAt: new Date(now.getTime() + row.ttlMinutes * 60_000),
		};
	}
	const { count } = await prisma.responseAction.updateMany({ where: { ...where, outcome: { in: from }, ...(op === "undo" ? { expiresAt: { gt: now } } : {}) }, data });
	if (!count) return { ok: false, reason: "conflict" };
	invalidateDelivery(env.databaseConfigId);
	const after = await prisma.responseAction.findFirst({ where });
	// SHIELD: block everywhere — undoing an action a block rests on at Edge ends that block on every
	// layer; approving a waiting AI Defense chain action fans it out like an automatic one.
	if (op === "undo") {
		await import("@/lib/platform/blocking/service").then(({ undoBlocksResting }) => undoBlocksResting(env, row.id, userId, now)).catch(() => undefined);
	} else if (op === "approve" && after) {
		await import("@/lib/platform/rogue/chains/respond").then(({ fanOutApprovedAction }) => fanOutApprovedAction(env, after, now)).catch(() => undefined);
	}
	return after ? { ok: true, action: toActionView(after, now) } : { ok: false, reason: "not_found" };
}

/** Challenges and blocks in force: what Edge is sent. Capped well under Edge's list size. */
export async function activeDecisions(databaseConfigId: string, now = new Date()): Promise<{ deny: string[]; challenge: string[] }> {
	const rows = await prisma.responseAction.findMany({
		where: { databaseConfigId, outcome: { in: [...ACTIVE_OUTCOMES] }, targetKind: "client_ip", expiresAt: { gt: now } },
		select: { target: true, outcome: true },
		orderBy: { createdAt: "desc" },
		take: 2000,
	});
	const deny = new Set<string>();
	const challenge = new Set<string>();
	for (const r of rows) {
		// Checked again on the way out: nothing internal ever reaches Edge's lists.
		if (blockRefusal(r.target)) continue;
		(r.outcome === "blocked" ? deny : challenge).add(canonical(r.target));
	}
	// SHIELD: threat intel — IP and network indicators of feeds marked "enforce at Edge" join the deny list as served.
	try {
		const { edgeDenyEntries } = await import("@/lib/security/threat-intel/store");
		for (const entry of await edgeDenyEntries(databaseConfigId, now)) deny.add(entry);
	} catch {
		// Threat intel never stops the response rules' own lists reaching Edge.
	}
	for (const d of deny) challenge.delete(d);
	return { deny: Array.from(deny), challenge: Array.from(challenge) };
}

/** Records challenges and blocks that ran out. Edge stops enforcing them on its own; this keeps the list honest. */
export async function sweepExpired(now = new Date()): Promise<number> {
	const { count } = await prisma.responseAction.updateMany({ where: { outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { lte: now } }, data: { outcome: "expired" } });
	return count;
}

// ------------------------------------------------------------ guard

const CONSOLE_LOOKBACK_MS = 7 * 86_400_000;

/**
 * Addresses people of the organisation used Shield360 from in the last week,
 * from the audit trail's own records. A rule never challenges or blocks them:
 * scripted test traffic from an administrator's machine must not lock them out.
 */
export async function consoleAddresses(organisationId: string, now = new Date()): Promise<Set<string>> {
	const rows = await prisma.auditEvent.findMany({
		where: { organisationId, actorType: "user", createdAt: { gte: new Date(now.getTime() - CONSOLE_LOOKBACK_MS) }, ip: { not: null } },
		select: { ip: true },
		distinct: ["ip"],
		take: 500,
	});
	const out = new Set<string>();
	for (const r of rows) if (r.ip && !blockRefusal(r.ip)) out.add(canonical(r.ip));
	return out;
}

/** The environment's allow list (with Edge's own allow list) and protected addresses. */
export async function guardFor(env: Environment, now = new Date()) {
	const [entries, edge, addresses] = await Promise.all([
		prisma.responseAllowEntry.findMany({ where: { databaseConfigId: env.databaseConfigId }, select: { value: true }, take: RESPONSE_LIMITS.allowEntries }),
		prisma.edgeSettings.findUnique({ where: { databaseConfigId: env.databaseConfigId }, select: { waf: true } }),
		consoleAddresses(env.organisationId, now),
	]);
	const edgeAllow = readStoredEdgeWaf(edge?.waf ?? null).access.allow;
	return { allow: [...entries.map((e) => e.value), ...edgeAllow], protectedAddresses: addresses };
}
