import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { loadAgentState } from "@/lib/platform/agent-authorization/state";
import { BLUEPRINT_DIMENSIONS, BLUEPRINT_LIMITS, BlueprintError, draftSpec, driftOf, parseSpec, readSpec, withDrift, type BlueprintSpec, type CurrentAccess, type DriftItem, type ObservedTarget } from "./spec";

// SHIELD: agent Blueprints — versions, approval, drift and taking drift in.
// Every function is scoped to the environment (tenant) and the agent; the
// routes check the caller's permission before calling them.

export const OBSERVE_DAYS = { draft: 30, drift: 7 } as const;
const DAY_MS = 86_400_000;

export type BlueprintView = {
	id: string;
	version: number;
	status: "draft" | "approved" | "superseded";
	spec: BlueprintSpec;
	source: string;
	note: string;
	createdByUserId: string;
	approvedByUserId: string | null;
	approvedAt: string | null;
	createdAt: string;
};

type Row = { id: string; version: number; status: string; spec: unknown; source: string; note: string; createdByUserId: string; approvedByUserId: string | null; approvedAt: Date | null; createdAt: Date };

const toView = (r: Row): BlueprintView => ({
	id: r.id,
	version: r.version,
	status: (["draft", "approved", "superseded"].includes(r.status) ? r.status : "superseded") as BlueprintView["status"],
	spec: readSpec(r.spec),
	source: r.source,
	note: r.note,
	createdByUserId: r.createdByUserId,
	approvedByUserId: r.approvedByUserId,
	approvedAt: r.approvedAt?.toISOString() ?? null,
	createdAt: r.createdAt.toISOString(),
});

async function agentIn(tenantId: string, agentId: string) {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true, name: true } });
	if (!agent) throw new BlueprintError(getMessage().AGENT_BLUEPRINT_AGENT_NOT_FOUND, 404);
	return agent;
}

/** What the agent holds now, in Blueprint terms; null when it is not in the environment. */
export async function currentAccess(tenantId: string, agentId: string, now = new Date()): Promise<CurrentAccess | null> {
	const state = await loadAgentState(tenantId, agentId, now, { withSpend: true });
	if (!state) return null;
	const live = (iso: string | null) => !iso || new Date(iso).getTime() > now.getTime();
	const tools: string[] = [];
	for (const g of state.grants) {
		if (g.resourceKind !== "tool_resource" || !g.slug || !live(g.expiresAt)) continue;
		if (g.allTools) tools.push(`${g.slug}.*`);
		else for (const t of g.tools) tools.push(`${g.slug}.${t}`);
	}
	return {
		models: state.profile?.models ?? [],
		tools,
		data: state.dataAuthorizations.filter((d) => d.enabled).flatMap((d) => d.tables),
		destinations: state.profile?.destinations ?? [],
		monthlySpendUsd: state.profile?.monthlySpendUsd ?? null,
		monthUsd: state.spend.monthUsd,
	};
}

/** The agent's decisions since a time, grouped by what was asked for and the outcome. */
export async function observedTargets(tenantId: string, agentId: string, since: Date): Promise<ObservedTarget[]> {
	const groups = await prisma.agentAuthorizationDecision.groupBy({
		by: ["dimension", "target", "outcome"],
		where: { databaseConfigId: tenantId, agentId, createdAt: { gte: since }, dimension: { in: [...BLUEPRINT_DIMENSIONS] }, NOT: { point: "simulate" } },
		_count: { _all: true },
		_max: { createdAt: true },
		orderBy: { _count: { target: "desc" } },
		take: 500,
	});
	return groups.map((g) => ({ dimension: g.dimension, target: g.target, outcome: g.outcome, count: g._count._all, lastAt: g._max.createdAt?.toISOString() ?? "" }));
}

export async function approvedBlueprint(tenantId: string, agentId: string): Promise<BlueprintView | null> {
	const row = await prisma.agentBlueprint.findFirst({ where: { databaseConfigId: tenantId, agentId, status: "approved" }, orderBy: { version: "desc" } });
	return row ? toView(row) : null;
}

export type BlueprintPage = {
	approved: BlueprintView | null;
	draft: BlueprintView | null;
	history: BlueprintView[];
	drift: DriftItem[];
	current: CurrentAccess | null;
	windowDays: number;
};

export async function blueprintPage(tenantId: string, agentId: string, now = new Date()): Promise<BlueprintPage> {
	await agentIn(tenantId, agentId);
	const [rows, current, observed] = await Promise.all([
		prisma.agentBlueprint.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: { version: "desc" }, take: 25 }),
		currentAccess(tenantId, agentId, now),
		observedTargets(tenantId, agentId, new Date(now.getTime() - OBSERVE_DAYS.drift * DAY_MS)),
	]);
	const views = rows.map(toView);
	const approved = views.find((v) => v.status === "approved") ?? null;
	const draft = views.find((v) => v.status === "draft") ?? null;
	return { approved, draft, history: views, drift: approved ? driftOf(approved.spec, current, observed) : [], current, windowDays: OBSERVE_DAYS.drift };
}

async function nextVersion(agentId: string): Promise<number> {
	const last = await prisma.agentBlueprint.findFirst({ where: { agentId }, orderBy: { version: "desc" }, select: { version: true } });
	return (last?.version ?? 0) + 1;
}

const noteOf = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, BLUEPRINT_LIMITS.note) : "");

/**
 * Saves a draft: the posted spec, or one drawn from what the agent holds and
 * used in the last 30 days. It replaces an earlier draft.
 */
export async function saveDraft(tenantId: string, agentId: string, userId: string, body: { spec?: unknown; note?: unknown; fromObserved?: unknown }, now = new Date()): Promise<BlueprintView> {
	await agentIn(tenantId, agentId);
	let spec: BlueprintSpec;
	let source = "manual";
	if (body.fromObserved === true) {
		const [current, observed] = await Promise.all([currentAccess(tenantId, agentId, now), observedTargets(tenantId, agentId, new Date(now.getTime() - OBSERVE_DAYS.draft * DAY_MS))]);
		spec = draftSpec(current, observed);
		source = "observed";
	} else {
		spec = parseSpec(body.spec);
	}
	const row = await prisma.$transaction(async (tx) => {
		await tx.agentBlueprint.updateMany({ where: { databaseConfigId: tenantId, agentId, status: "draft" }, data: { status: "superseded" } });
		const last = await tx.agentBlueprint.findFirst({ where: { agentId }, orderBy: { version: "desc" }, select: { version: true } });
		return tx.agentBlueprint.create({
			data: { databaseConfigId: tenantId, agentId, version: (last?.version ?? 0) + 1, status: "draft", spec, source, note: noteOf(body.note), createdByUserId: userId },
		});
	});
	return toView(row);
}

/** Approves the draft: it becomes the version drift is measured against. */
export async function approveDraft(tenantId: string, agentId: string, draftId: string, userId: string, now = new Date()): Promise<BlueprintView> {
	const m = getMessage();
	await agentIn(tenantId, agentId);
	const row = await prisma.$transaction(async (tx) => {
		const draft = await tx.agentBlueprint.findFirst({ where: { id: draftId, databaseConfigId: tenantId, agentId, status: "draft" } });
		if (!draft) throw new BlueprintError(m.AGENT_BLUEPRINT_NO_DRAFT, 404);
		await tx.agentBlueprint.updateMany({ where: { databaseConfigId: tenantId, agentId, status: "approved" }, data: { status: "superseded" } });
		return tx.agentBlueprint.update({ where: { id: draft.id }, data: { status: "approved", approvedByUserId: userId, approvedAt: now } });
	});
	forgetApproved(agentId);
	return toView(row);
}

/**
 * Takes drift into the Blueprint as a new approved version. Only items that
 * are drift right now are taken; anything else in the request is ignored.
 */
export async function acceptDrift(tenantId: string, agentId: string, userId: string, body: { items?: unknown; note?: unknown }, now = new Date()): Promise<BlueprintView> {
	const m = getMessage();
	const page = await blueprintPage(tenantId, agentId, now);
	if (!page.approved) throw new BlueprintError(m.AGENT_BLUEPRINT_NONE_APPROVED, 409);
	const wanted = Array.isArray(body.items) ? body.items : [];
	const keyOf = (i: { kind?: unknown; dimension?: unknown; target?: unknown }) => `${String(i.kind)}\u0000${String(i.dimension)}\u0000${String(i.target)}`;
	const asked = new Set(wanted.filter((i): i is Record<string, unknown> => !!i && typeof i === "object").map(keyOf));
	const items = page.drift.filter((d) => asked.has(keyOf(d)));
	if (!items.length) throw new BlueprintError(m.AGENT_BLUEPRINT_NO_DRIFT_CHOSEN);
	const spec = withDrift(page.approved.spec, items, page.current);
	const version = await nextVersion(agentId);
	const row = await prisma.$transaction(async (tx) => {
		await tx.agentBlueprint.updateMany({ where: { databaseConfigId: tenantId, agentId, status: "approved" }, data: { status: "superseded" } });
		return tx.agentBlueprint.create({
			data: { databaseConfigId: tenantId, agentId, version, status: "approved", spec, source: "drift", note: noteOf(body.note), createdByUserId: userId, approvedByUserId: userId, approvedAt: now },
		});
	});
	forgetApproved(agentId);
	return toView(row);
}

// ── The approved spec, cached briefly for the decision path ───────────────

const CACHE_MS = 60_000;
const cache = new Map<string, { spec: BlueprintSpec | null; at: number }>();

export function forgetApproved(agentId: string) {
	cache.delete(agentId);
}

/** The agent's approved spec, read at most once a minute per instance. */
export async function approvedSpecCached(tenantId: string, agentId: string, now = Date.now()): Promise<BlueprintSpec | null> {
	const hit = cache.get(agentId);
	if (hit && now - hit.at < CACHE_MS) return hit.spec;
	const approved = await approvedBlueprint(tenantId, agentId);
	if (cache.size > 5000) cache.clear();
	cache.set(agentId, { spec: approved?.spec ?? null, at: now });
	return approved?.spec ?? null;
}
