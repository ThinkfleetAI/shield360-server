// SHIELD: transports — the stored transports, and the steps on them.
//
// Every read and write names the organisation and project the caller is
// working in (resolved from their session, never from the request); a
// transport of another project is not found. The environments of a new
// transport must both belong to that project. Each step writes an event, and
// is applied only while the transport is still in the status it was read in,
// so two people acting at once cannot both move it.
//
// Release and rollback read the target's live state first (plan.ts) and stop
// before writing anything when the target was changed by other means. A
// release that stopped half way leaves the transport approved; running it
// again skips what is already in place.

import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { getChangeControl, frozenResponse } from "@/lib/platform/change-control/settings";
import { freezeStops } from "@/lib/platform/change-control/types";
import { defaultArtifactIO, type ArtifactIO } from "./artifacts";
import type { ItemRef, TransportCreate, TransportFilters } from "./input";
import { hasConflict, planItems, sameState, stateKey, type Direction } from "./plan";
import {
	TRANSPORT_LIMITS,
	type ArtifactSnapshot,
	type PromptSnapshot,
	type ReleaseLogEntry,
	type TransportDetail,
	type TransportItem,
	type TransportStatus,
	type TransportView,
} from "./types";
import { TRANSPORT_EVENT_SELECT, TRANSPORT_SELECT, toTransportEvent, toTransportView, type TransportEventRow, type TransportRow } from "./view";
import { applyStep, type Actor, type StepInput } from "./workflow";

export type Scope = {
	organisationId: string;
	projectId: string;
	/** An Auditor reads only transports into or out of their one environment. */
	onlyDatabaseConfigId?: string | null;
};

export type Refusal = { err: string; status: 400 | 403 | 404 | 409 | 423 | 500; code?: string; response?: Response; log?: ReleaseLogEntry[] };

export type Environment = { databaseConfigId: string; environment: string; name: string };

const ORDER = ["development", "dev", "test", "qa", "staging", "stage", "preprod", "uat", "production", "prod"];
const rank = (env: string) => {
	const i = ORDER.indexOf(env.toLowerCase());
	return i < 0 ? ORDER.length / 2 : i;
};

/** The project's environments the caller may use, in promotion order (development before staging before production). */
export async function environmentsOf(projectId: string, userId: string): Promise<Environment[]> {
	const rows = await prisma.databaseConfig.findMany({
		where: { projectId, dbUsers: { some: { userId } } },
		select: { id: true, name: true, environment: true },
		orderBy: { createdAt: "asc" },
	});
	return rows
		.map((r) => ({ databaseConfigId: r.id, environment: r.environment || "production", name: r.name }))
		.sort((a, b) => rank(a.environment) - rank(b.environment) || a.environment.localeCompare(b.environment));
}

const scopeWhere = (scope: Scope) => ({
	organisationId: scope.organisationId,
	projectId: scope.projectId,
	...(scope.onlyDatabaseConfigId ? { OR: [{ sourceDatabaseConfigId: scope.onlyDatabaseConfigId }, { targetDatabaseConfigId: scope.onlyDatabaseConfigId }] } : {}),
});

export async function listTransports(scope: Scope, filters: TransportFilters): Promise<TransportView[]> {
	const status =
		filters.status === "open" ? { status: { in: ["draft", "submitted", "approved"] } } : filters.status ? { status: filters.status } : {};
	const rows = (await prisma.transport.findMany({
		where: { ...scopeWhere(scope), ...status },
		select: TRANSPORT_SELECT,
		orderBy: { createdAt: "desc" },
		take: TRANSPORT_LIMITS.list,
	})) as unknown as TransportRow[];
	return rows.map(toTransportView);
}

/** Every transport of the scope, for the counts beside the list. */
export async function countByStatus(scope: Scope): Promise<Record<string, number>> {
	const groups = await prisma.transport.groupBy({ by: ["status"], where: scopeWhere(scope), _count: { _all: true } });
	return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
}

export async function getTransport(scope: Scope, id: string): Promise<TransportDetail | null> {
	const row = (await prisma.transport.findFirst({ where: { id, ...scopeWhere(scope) }, select: TRANSPORT_SELECT })) as unknown as TransportRow | null;
	if (!row) return null;
	const events = (await prisma.transportEvent.findMany({
		where: { transportId: id },
		select: TRANSPORT_EVENT_SELECT,
		orderBy: { createdAt: "asc" },
		take: 200,
	})) as TransportEventRow[];
	return { ...toTransportView(row), events: events.map(toTransportEvent) };
}

// ---------------------------------------------------------------- items

const shortHash = (value: string) => createHash("sha256").update(value, "utf8").digest("hex").slice(0, 7);

/** The label of one side of an item: a prompt's version, or a short hash of the settings. */
export function versionLabel(item: Pick<TransportItem, "artifactType">, snapshot: ArtifactSnapshot | null): string {
	if (!snapshot) return "";
	if (item.artifactType === "prompt") return (snapshot as PromptSnapshot).version || "";
	return `#${shortHash(stateKey(item.artifactType, snapshot))}`;
}

const NAMES: Record<string, (m: ReturnType<typeof getMessage>) => string> = {
	approved_models: (m) => m.TRANSPORT_ARTIFACT_APPROVED_MODELS,
	enforcement_policy: (m) => m.TRANSPORT_ARTIFACT_ENFORCEMENT,
};

/**
 * The items of a new transport, read from both environments: the target's
 * state now (before) and the source's (after). An item that would change
 * nothing is refused, except a prompt the target serves unpinned at the same
 * version: transporting it pins the target, so later versions no longer
 * reach it without a transport.
 */
export async function buildItems(refs: ItemRef[], sourceId: string, targetId: string, io: ArtifactIO = defaultArtifactIO): Promise<[Refusal | null, TransportItem[]]> {
	const m = getMessage();
	const items: TransportItem[] = [];
	for (let i = 0; i < refs.length; i++) {
		const ref = refs[i];
		const [after, before] = await Promise.all([io.read(ref.artifactType, ref.artifactKey, sourceId), io.read(ref.artifactType, ref.artifactKey, targetId)]);
		if (!after) return [{ err: m.TRANSPORT_ITEM_NOT_IN_SOURCE(ref.artifactKey), status: 400 }, []];
		const beforeState: ArtifactSnapshot =
			before ?? (ref.artifactType === "prompt" ? ({ version: "", text: "", pinned: false } as PromptSnapshot) : ({} as ArtifactSnapshot));
		const pinsTarget = ref.artifactType === "prompt" && !(beforeState as PromptSnapshot).pinned;
		if (sameState(ref.artifactType, beforeState, after) && !pinsTarget) return [{ err: m.TRANSPORT_ITEM_UNCHANGED(ref.artifactKey), status: 400 }, []];
		const afterState: ArtifactSnapshot = ref.artifactType === "prompt" ? { ...(after as PromptSnapshot), pinned: true } : after;
		const item: TransportItem = {
			id: `i${i + 1}`,
			artifactType: ref.artifactType,
			artifactKey: ref.artifactKey,
			artifactName: ref.artifactType === "prompt" ? ref.artifactKey : NAMES[ref.artifactType](m),
			fromVersion: "",
			toVersion: "",
			before: beforeState,
			after: afterState,
		};
		item.fromVersion = versionLabel(item, before ? beforeState : null);
		item.toVersion = versionLabel(item, afterState);
		items.push(item);
	}
	return [null, items];
}

// ---------------------------------------------------------------- create

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

export async function createTransport(
	scope: Scope,
	input: TransportCreate,
	userId: string,
	environments: Environment[],
	io: ArtifactIO = defaultArtifactIO
): Promise<[Refusal | null, TransportView | null]> {
	const m = getMessage();
	const source = environments.find((e) => e.databaseConfigId === input.sourceDatabaseConfigId);
	const target = environments.find((e) => e.databaseConfigId === input.targetDatabaseConfigId);
	if (!source || !target) return [{ err: m.TRANSPORT_ENVIRONMENT_NOT_FOUND, status: 404 }, null];
	const [refusal, items] = await buildItems(input.items, source.databaseConfigId, target.databaseConfigId, io);
	if (refusal) return [refusal, null];
	const now = new Date();
	const status: TransportStatus = input.submit ? "submitted" : "draft";
	for (let attempt = 1; ; attempt++) {
		try {
			const row = await prisma.$transaction(async (tx) => {
				const last = await tx.transport.findFirst({ where: { projectId: scope.projectId }, orderBy: { number: "desc" }, select: { number: true } });
				const created = (await tx.transport.create({
					data: {
						organisationId: scope.organisationId,
						projectId: scope.projectId,
						number: (last?.number ?? 0) + 1,
						title: input.title,
						description: input.description,
						sourceDatabaseConfigId: source.databaseConfigId,
						targetDatabaseConfigId: target.databaseConfigId,
						sourceEnvironment: source.environment,
						targetEnvironment: target.environment,
						status,
						items: items as unknown as object,
						requesterUserId: userId,
						submittedAt: input.submit ? now : null,
					},
					select: TRANSPORT_SELECT,
				})) as unknown as TransportRow;
				await tx.transportEvent.create({ data: { transportId: created.id, organisationId: scope.organisationId, action: "create", fromStatus: null, toStatus: "draft", actorUserId: userId } });
				if (input.submit) {
					await tx.transportEvent.create({ data: { transportId: created.id, organisationId: scope.organisationId, action: "submit", fromStatus: "draft", toStatus: "submitted", actorUserId: userId } });
				}
				return created;
			});
			return [null, toTransportView(row)];
		} catch (err) {
			// Two transports took the same number at once: take the next.
			if (attempt < 3 && isUniqueViolation(err)) continue;
			throw err;
		}
	}
}

// ---------------------------------------------------------------- release and rollback

export type RunResult = { ok: boolean; code: "applied" | "conflict" | "failed"; log: ReleaseLogEntry[] };

/**
 * Applies a transport's items to its target, or restores them. Reads every
 * item's live state first; a conflict on any item writes nothing. Items
 * already in place are skipped (a release also re-pins a prompt, which is
 * idempotent). The first failure stops the run.
 */
export async function runItems(
	transport: TransportView,
	direction: Direction,
	ctx: { organisationId: string; userId: string; approverUserId: string | null },
	io: ArtifactIO = defaultArtifactIO,
	now = new Date()
): Promise<RunResult> {
	const at = now.toISOString();
	const target = transport.targetDatabaseConfigId;
	const live = new Map<string, ArtifactSnapshot | null>();
	for (const item of transport.items) live.set(item.id, await io.read(item.artifactType, item.artifactKey, target));
	const plans = planItems(transport.items, live, direction);
	const entry = (itemId: string, artifactType: TransportItem["artifactType"], outcome: ReleaseLogEntry["outcome"], code: string): ReleaseLogEntry => ({
		at,
		action: direction,
		itemId,
		artifactType,
		outcome,
		code,
	});
	if (hasConflict(plans)) {
		return { ok: false, code: "conflict", log: plans.filter((p) => p.outcome === "conflict").map((p) => entry(p.item.id, p.item.artifactType, "conflict", "target_changed")) };
	}
	const log: ReleaseLogEntry[] = [];
	const writeCtx = { organisationId: ctx.organisationId, transportId: transport.id, reference: transport.reference, userId: ctx.userId, approverUserId: ctx.approverUserId };
	for (const plan of plans) {
		const { item } = plan;
		const repin = plan.outcome === "already" && direction === "release" && item.artifactType === "prompt";
		if (plan.outcome === "already" && !repin) {
			log.push(entry(item.id, item.artifactType, "already", "unchanged"));
			continue;
		}
		try {
			const code = await io.write(item.artifactType, item.artifactKey, target, plan.write, writeCtx);
			log.push(entry(item.id, item.artifactType, plan.outcome === "already" ? "already" : "applied", code));
		} catch (err) {
			const code = (err as { code?: unknown })?.code;
			log.push(entry(item.id, item.artifactType, "failed", typeof code === "string" ? code.slice(0, 64) : "write_failed"));
			return { ok: false, code: "failed", log };
		}
	}
	return { ok: true, code: "applied", log };
}

export type StepSaved = { before: TransportView; after: TransportView; run: RunResult | null };

/**
 * One step on a transport. The workflow decides whether this actor may take
 * it; release and rollback then run the items, and the status moves only when
 * every item is in place. The run's log is kept either way.
 */
export async function stepTransport(
	scope: Scope,
	id: string,
	input: StepInput,
	actor: Actor,
	io: ArtifactIO = defaultArtifactIO,
	now = new Date()
): Promise<[Refusal | null, StepSaved | null]> {
	const m = getMessage();
	const current = await getTransport(scope, id);
	if (!current) return [{ err: m.TRANSPORT_NOT_FOUND, status: 404 }, null];
	const [refused, step] = applyStep({ status: current.status, requesterUserId: current.requesterUserId, itemCount: current.items.length }, input, actor, now);
	if (refused || !step) return [refused, null];

	let run: RunResult | null = null;
	let releaseLog: ReleaseLogEntry[] | null = null;
	if (input.action === "release" || input.action === "rollback") {
		// A change freeze stops releases and rollbacks as it stops policy changes.
		const control = await getChangeControl(scope.organisationId);
		if (freezeStops(control.freeze, actor.userId, now)) return [{ err: m.TRANSPORT_FROZEN, status: 423, code: "change_freeze", response: frozenResponse(control.freeze) }, null];
		run = await runItems(current, input.action, { organisationId: scope.organisationId, userId: actor.userId, approverUserId: current.approverUserId }, io, now);
		const log = [...current.releaseLog, ...run.log].slice(-200);
		if (!run.ok) {
			await prisma.transport.updateMany({ where: { id, status: current.status }, data: { releaseLog: log as unknown as object } });
			const err = run.code === "conflict" ? m.TRANSPORT_TARGET_CHANGED(current.targetEnvironment) : m.TRANSPORT_RUN_FAILED;
			return [{ err, status: run.code === "conflict" ? 409 : 500, code: run.code, log: run.log }, null];
		}
		releaseLog = log;
	}

	const updated = await prisma.$transaction(async (tx) => {
		const { count } = await tx.transport.updateMany({
			where: { id, status: current.status, updatedAt: new Date(current.updatedAt) },
			data: { ...step.patch, ...(releaseLog ? { releaseLog: releaseLog as unknown as object } : {}) },
		});
		if (count !== 1) return null;
		await tx.transportEvent.create({ data: { transportId: id, organisationId: scope.organisationId, action: input.action, fromStatus: step.from, toStatus: step.to, actorUserId: actor.userId } });
		return (await tx.transport.findUnique({ where: { id }, select: TRANSPORT_SELECT })) as unknown as TransportRow;
	});
	if (!updated) return [{ err: m.TRANSPORT_CHANGED_MEANWHILE, status: 409 }, null];
	return [null, { before: current, after: toTransportView(updated), run }];
}
