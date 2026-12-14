import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { edgeLayer } from "./edge-layer";
// SHIELD: host agent.
import { hostLayer } from "./host-layer";
import { defendLayer, externalFirewallLayer, raspLayer, type BlockLayer, type LayerContext, type LayerEnvironment, type LayerResult, type StoredTarget } from "./layers";
import {
	asTargetReason,
	hostOutcomes,
	orderTargets,
	summarize,
	type BlockActorKind,
	type BlockAction,
	type BlockLayerId,
	type BlockOrigin,
	type BlockRequest,
	type BlockScopeKind,
	type BlockTargetView,
	type BlockView,
	type TargetStatus,
} from "./model";

// SHIELD: block everywhere — THE shared function. Every way of blocking an
// actor (the block dialog, "Block this IP", response rules, the RASP
// decision queue and, from AI Defense phase 3, automatic containment) calls
// blockEverywhere; undoBlock and retryTarget complete it. Each call:
//
//   1. records the block (who, what, where, until when, why, from where);
//   2. asks every layer to enforce it in every chosen environment;
//   3. records each target's honest outcome — applied, pending, failed (with
//      the reason, and whether a retry can help) or not supported (why);
//   4. returns the block with its targets, failures first.
//
// A layer that throws is recorded as failed for its targets; it never stops
// the others. Callers must have checked the scope (scope.ts resolveScope).

export type BlockEverywhereInput = {
	organisationId: string;
	userId: string;
	callerAddress: string | null;
	request: BlockRequest;
	environments: LayerEnvironment[];
	origin: BlockOrigin;
	now?: Date;
};

export type BlockDeps = { layers: BlockLayer[] };
export const liveBlockDeps = (): BlockDeps => ({ layers: [edgeLayer(), defendLayer, raspLayer, externalFirewallLayer, hostLayer()] });

type BlockRow = {
	id: string;
	organisationId: string;
	actorKind: string;
	actorValue: string;
	action: string;
	paths: string[];
	scope: string;
	databaseConfigIds: string[];
	origin: string;
	reason: string | null;
	ttlMinutes: number;
	widenPaths: boolean;
	expiresAt: Date;
	undoneAt: Date | null;
	createdByUserId: string | null;
	createdAt: Date;
};
type TargetRow = StoredTarget & { blockId: string; reason: string | null; detail: string | null; retryable: boolean; widened: boolean; attempts: number; updatedAt: Date };

export const sourceOf = (blockId: string) => `block:${blockId}`;

async function environmentNames(ids: string[]): Promise<Map<string, { name: string; projectName: string }>> {
	const out = new Map<string, { name: string; projectName: string }>();
	if (!ids.length) return out;
	const configs = await prisma.databaseConfig.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, projectId: true } });
	const projectIds = Array.from(new Set(configs.map((c) => c.projectId).filter((p): p is string => !!p)));
	const projects = projectIds.length ? await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } }) : [];
	const names = new Map(projects.map((p) => [p.id, p.name]));
	for (const c of configs) out.set(c.id, { name: c.name, projectName: (c.projectId && names.get(c.projectId)) || "" });
	return out;
}

/** Each host's report for the host layer's targets ("applied on 3 of 4 hosts; host-x: failed, why"). Never fails the view. */
async function addHostOutcomes(blockId: string, views: BlockTargetView[]): Promise<void> {
	const hostTargets = views.filter((v) => v.layer === "host" && v.status !== "not_supported" && v.databaseConfigId);
	if (!hostTargets.length) return;
	try {
		const results = await prisma.hostBlockResult.findMany({ where: { blockId }, select: { hostAgentId: true, databaseConfigId: true, status: true, reason: true }, take: 2000 });
		const hosts = results.length ? await prisma.hostAgent.findMany({ where: { id: { in: results.map((r) => r.hostAgentId) } }, select: { id: true, hostname: true } }) : [];
		const names = new Map(hosts.map((h) => [h.id, h.hostname]));
		for (const v of hostTargets) {
			const mine = results.filter((r) => r.databaseConfigId === v.databaseConfigId).map((r) => ({ hostname: names.get(r.hostAgentId) ?? "?", status: r.status, reason: r.reason }));
			v.hosts = hostOutcomes(Number(v.detail) || 0, mine);
		}
	} catch {
		// The block view stands without the per-host detail.
	}
}

export async function blockView(row: BlockRow, now = new Date()): Promise<BlockView> {
	const targets = (await prisma.blockActionTarget.findMany({ where: { blockId: row.id }, take: 2000 })) as TargetRow[];
	const names = await environmentNames(Array.from(new Set(targets.map((t) => t.databaseConfigId).filter((d): d is string => !!d))));
	const views: BlockTargetView[] = targets.map((t) => ({
		id: t.id,
		layer: t.layer as BlockLayerId,
		databaseConfigId: t.databaseConfigId,
		environmentName: t.databaseConfigId ? names.get(t.databaseConfigId)?.name ?? null : null,
		projectName: t.databaseConfigId ? names.get(t.databaseConfigId)?.projectName ?? null : null,
		targetName: t.targetName,
		status: t.status as TargetStatus,
		reason: t.reason ? asTargetReason(t.reason) : null,
		detail: t.detail,
		retryable: t.retryable,
		widened: t.widened,
		updatedAt: t.updatedAt.toISOString(),
	}));
	await addHostOutcomes(row.id, views);
	return {
		id: row.id,
		actor: { kind: row.actorKind as BlockActorKind, value: row.actorValue },
		action: row.action as BlockAction,
		paths: row.paths,
		scope: row.scope as BlockScopeKind,
		origin: row.origin as BlockOrigin,
		reason: row.reason,
		expiresAt: row.expiresAt.toISOString(),
		createdAt: row.createdAt.toISOString(),
		undoneAt: row.undoneAt?.toISOString() ?? null,
		expired: !row.undoneAt && row.expiresAt <= now,
		targets: orderTargets(views),
		summary: summarize(views),
	};
}

function contextOf(row: BlockRow, environments: LayerEnvironment[], userId: string, callerAddress: string | null): LayerContext {
	return {
		blockId: row.id,
		organisationId: row.organisationId,
		environments,
		actor: { kind: row.actorKind as BlockActorKind, value: row.actorValue },
		action: row.action as BlockAction,
		paths: row.paths,
		expiresAt: row.expiresAt,
		ttlMinutes: row.ttlMinutes,
		userId,
		callerAddress,
		widenPaths: row.widenPaths,
		source: sourceOf(row.id),
	};
}

async function runLayer(layer: BlockLayer, run: () => Promise<LayerResult[]>, fallbackEnvs: (string | null)[]): Promise<LayerResult[]> {
	try {
		return await run();
	} catch (error) {
		consoleLog("block everywhere: layer failed", layer.id, (error as Error)?.name ?? "error");
		return fallbackEnvs.map((databaseConfigId) => ({ layer: layer.id, databaseConfigId, targetRef: null, targetName: layer.id, status: "failed" as const, reason: "error" as const, detail: null, retryable: true, widened: false }));
	}
}

const targetData = (r: LayerResult) => ({
	layer: r.layer,
	databaseConfigId: r.databaseConfigId,
	targetRef: r.targetRef,
	targetName: r.targetName.slice(0, 120),
	status: r.status,
	reason: r.reason,
	detail: r.detail?.slice(0, 200) ?? null,
	retryable: r.retryable,
	widened: r.widened,
});

/** One block or challenge for one actor, in every chosen environment, on every layer that can enforce it. */
export async function blockEverywhere(input: BlockEverywhereInput, deps: BlockDeps = liveBlockDeps()): Promise<BlockView> {
	const now = input.now ?? new Date();
	const { request } = input;
	const row = (await prisma.blockAction.create({
		data: {
			organisationId: input.organisationId,
			actorKind: request.actor.kind,
			actorValue: request.actor.value,
			action: request.action,
			paths: request.paths,
			scope: request.scope.kind,
			databaseConfigIds: input.environments.map((e) => e.databaseConfigId),
			origin: input.origin,
			reason: request.reason,
			ttlMinutes: request.ttlMinutes,
			widenPaths: request.widenPaths,
			expiresAt: new Date(now.getTime() + request.ttlMinutes * 60_000),
			createdByUserId: input.userId,
		},
	})) as BlockRow;
	const ctx = contextOf(row, input.environments, input.userId, input.callerAddress);
	for (const layer of deps.layers) {
		const results = await runLayer(layer, () => layer.enforce(ctx), layer.id === "edge" || layer.id === "host" ? input.environments.map((e) => e.databaseConfigId) : [null]);
		if (results.length) await prisma.blockActionTarget.createMany({ data: results.map((r) => ({ blockId: row.id, ...targetData(r), attempts: 1 })) });
	}
	return blockView(row, now);
}

export async function getBlock(organisationId: string, id: string): Promise<BlockRow | null> {
	return (await prisma.blockAction.findFirst({ where: { id, organisationId } })) as BlockRow | null;
}

export async function environmentsOfBlock(row: BlockRow): Promise<LayerEnvironment[]> {
	const { environmentsOf } = await import("./scope");
	return environmentsOf(row.organisationId, { ids: row.databaseConfigIds });
}

/** One-click undo: every layer takes its part away; each target records whether that landed. */
export async function undoBlock(row: BlockRow, userId: string, deps: BlockDeps = liveBlockDeps(), now = new Date()): Promise<BlockView> {
	const { count } = await prisma.blockAction.updateMany({ where: { id: row.id, undoneAt: null }, data: { undoneAt: now, undoneByUserId: userId } });
	const environments = await environmentsOfBlock(row);
	const ctx = contextOf(row, environments, userId, null);
	const targets = (await prisma.blockActionTarget.findMany({ where: { blockId: row.id } })) as TargetRow[];
	for (const layer of deps.layers) {
		const mine = targets.filter((t) => t.layer === layer.id && (count > 0 || t.status !== "removed"));
		if (!mine.length) continue;
		const results = await runLayer(layer, () => layer.release(ctx, mine), mine.map((t) => t.databaseConfigId));
		for (const [i, t] of mine.entries()) {
			const r = results[i] ?? { status: "failed", reason: "error", detail: null, retryable: true };
			await prisma.blockActionTarget.updateMany({ where: { id: t.id }, data: { status: r.status, reason: r.reason, detail: r.detail ?? null, retryable: r.retryable } });
		}
	}
	return blockView({ ...row, undoneAt: row.undoneAt ?? now }, now);
}

/**
 * A response action was undone outside the block (the Automatic responses
 * tab): every live block whose Edge part is that action is undone too, on
 * every layer. A block undone from its own dialog is already marked undone
 * before its Edge part goes, so this never runs twice for one block.
 */
export async function undoBlocksResting(env: { organisationId: string; databaseConfigId: string }, responseActionId: string, userId: string, now = new Date(), deps?: BlockDeps): Promise<number> {
	const targets = await prisma.blockActionTarget.findMany({ where: { layer: "edge", targetRef: responseActionId, databaseConfigId: env.databaseConfigId }, select: { blockId: true }, take: 50 });
	if (!targets.length) return 0;
	const rows = (await prisma.blockAction.findMany({ where: { id: { in: Array.from(new Set(targets.map((t) => t.blockId))) }, organisationId: env.organisationId, undoneAt: null }, take: 50 })) as BlockRow[];
	for (const row of rows) await undoBlock(row, userId, deps ?? liveBlockDeps(), now);
	return rows.length;
}

/** Retry one failed target: its layer enforces again, for its environment only (layers are idempotent). */
export async function retryTarget(row: BlockRow, targetId: string, userId: string, callerAddress: string | null, deps: BlockDeps = liveBlockDeps(), now = new Date()): Promise<BlockView | "not_found" | "not_retryable"> {
	const target = (await prisma.blockActionTarget.findFirst({ where: { id: targetId, blockId: row.id } })) as TargetRow | null;
	if (!target) return "not_found";
	if (row.undoneAt || row.expiresAt <= now || !(target.status === "failed" || target.status === "pending") || !target.retryable) return "not_retryable";
	const layer = deps.layers.find((l) => l.id === target.layer);
	if (!layer) return "not_retryable";
	const environments = (await environmentsOfBlock(row)).filter((e) => !target.databaseConfigId || e.databaseConfigId === target.databaseConfigId);
	const ctx = contextOf({ ...row, ttlMinutes: Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 60_000)) }, environments, userId, callerAddress);
	const results = await runLayer(layer, () => layer.enforce(ctx), [target.databaseConfigId]);
	const match = results.find((r) => r.targetRef === target.targetRef && target.targetRef) ?? results.find((r) => r.databaseConfigId === target.databaseConfigId) ?? results[0];
	if (match) await prisma.blockActionTarget.updateMany({ where: { id: target.id }, data: { ...targetData(match), attempts: target.attempts + 1 } });
	return blockView(row, now);
}

/** Recent blocks of the organization that reached any of the environments (all when none are given). */
export async function listBlocks(organisationId: string, databaseConfigIds: string[] | null, limit = 50, now = new Date()): Promise<BlockView[]> {
	const rows = (await prisma.blockAction.findMany({
		where: { organisationId, ...(databaseConfigIds ? { databaseConfigIds: { hasSome: databaseConfigIds } } : {}) },
		orderBy: { createdAt: "desc" },
		take: Math.min(Math.max(limit, 1), 100),
	})) as BlockRow[];
	return Promise.all(rows.map((r) => blockView(r, now)));
}

export type { BlockRow };
