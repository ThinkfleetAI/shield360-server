import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import { ManagedError } from "@/lib/managed/grants";
import { managedProvider } from "@/lib/managed/providers";
import {
	ACTION_STATUSES,
	parseActionParams,
	requestExpiry,
	type ActionParams,
	type ActionRequestInput,
	type ActionStatus,
} from "@/lib/managed/actions-policy";
import { actingPrincipal, executeAction, missingPermission, undoAction, undoRecordOf, type UndoRecord } from "@/lib/managed/executors";
import { consoleLog } from "@/utils/log";

// SHIELD: managed tiers — customer-approved actions.
//
// A Guard or Guard+ provider asks for an action about one of its findings
// (what, why, impact); the organisation sees it with how to undo it and
// approves or declines it within 72 hours. Only on approval does the server
// run it (executors.ts), as the approving admin, with the provider recorded
// as the one who asked. Every executed action keeps its undo: one click for
// the organisation, or on its own at revertAt when it was timed. Requests,
// decisions, executions, undos, expiries and reverts are all audited.
//
// The provider never runs anything: the request guard (policy.ts) refuses
// them every route here but proposing, and these functions check again.

const db = async () => (await import("@/lib/prisma")).default;

/** Transient states while an action runs or is undone, so it never runs twice. */
const RUNNING = "running";
const UNDOING = "undoing";

export type ActionRow = {
	id: string;
	databaseConfigId: string;
	findingId: string | null;
	source: "request" | "playbook";
	playbookId: string | null;
	playbookName: string | null;
	kind: ActionParams["kind"];
	params: ActionParams | null;
	/** What it does, in words. */
	what: string;
	reason: string;
	/** The provider's own words on impact, when given. */
	impact: string | null;
	/** What it means for traffic, in general. */
	impactDefault: string;
	/** How it is undone. */
	undoHow: string;
	durationMinutes: number | null;
	status: ActionStatus | typeof RUNNING | typeof UNDOING;
	providerName: string;
	requestedByName: string;
	decidedAt: string | null;
	decisionNote: string | null;
	executedAt: string | null;
	revertAt: string | null;
	undoneAt: string | null;
	failureReason: string | null;
	expiresAt: string;
	createdAt: string;
	canUndo: boolean;
};

const SELECT = {
	id: true,
	organisationId: true,
	databaseConfigId: true,
	providerGrantId: true,
	providerKey: true,
	findingId: true,
	source: true,
	playbookId: true,
	playbook: { select: { name: true } },
	kind: true,
	params: true,
	reason: true,
	impact: true,
	durationMinutes: true,
	status: true,
	requestedByUserId: true,
	requestedByName: true,
	decidedByUserId: true,
	decidedAt: true,
	decisionNote: true,
	executedAt: true,
	executedAsUserId: true,
	undo: true,
	failureReason: true,
	revertAt: true,
	undoneAt: true,
	expiresAt: true,
	createdAt: true,
} as const;

type Stored = Prisma.ManagedActionRequestGetPayload<{ select: typeof SELECT }>;

/** The stored parameters, checked again: a row is never trusted to be well formed. */
export function paramsOf(kind: string, raw: unknown): ActionParams | null {
	const [err, params] = parseActionParams(kind, raw);
	return err ? null : params;
}

export function describeAction(params: ActionParams | null, kind: string) {
	const m = getMessage();
	if (!params) return { what: m.MANAGED_ACTION_UNKNOWN, impactDefault: "", undoHow: "" };
	return { what: m.MANAGED_ACTION_WHAT(params), impactDefault: m.MANAGED_ACTION_IMPACT[params.kind] ?? "", undoHow: m.MANAGED_ACTION_UNDO_HOW[params.kind] ?? kind };
}

export function rowOf(r: Stored): ActionRow {
	const params = paramsOf(r.kind, r.params);
	const undo = undoRecordOf(r.undo);
	return {
		id: r.id,
		databaseConfigId: r.databaseConfigId,
		findingId: r.findingId,
		source: r.source === "playbook" ? "playbook" : "request",
		playbookId: r.playbookId,
		playbookName: r.playbook?.name ?? null,
		kind: (params?.kind ?? r.kind) as ActionParams["kind"],
		params,
		...describeAction(params, r.kind),
		reason: r.reason,
		impact: r.impact,
		durationMinutes: r.durationMinutes,
		status: r.status as ActionRow["status"],
		providerName: managedProvider(r.providerKey)?.name ?? r.providerKey,
		requestedByName: r.requestedByName,
		decidedAt: r.decidedAt?.toISOString() ?? null,
		decisionNote: r.decisionNote,
		executedAt: r.executedAt?.toISOString() ?? null,
		revertAt: r.revertAt?.toISOString() ?? null,
		undoneAt: r.undoneAt?.toISOString() ?? null,
		failureReason: r.failureReason,
		expiresAt: r.expiresAt.toISOString(),
		createdAt: r.createdAt.toISOString(),
		canUndo: r.status === "executed" && !!undo,
	};
}

// ------------------------------------------------------------------ audit

type AuditInput = { action: string; targetId: string; metadata: Record<string, unknown>; outcome?: "success" | "failed" };

/** Recorded as the signed-in caller (a provider's staff are marked "on behalf of" their provider). */
async function auditAsCaller(input: AuditInput) {
	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({
		action: input.action,
		category: "change",
		targetType: "managed_action",
		targetId: input.targetId,
		metadata: { ...input.metadata, ...(input.outcome === "failed" ? { outcome: "error" } : {}) },
	}).catch((err: unknown) => consoleLog(`Managed action audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

/** Recorded with a stated actor: the admin an action ran as, or the system for expiries and reverts. */
export async function auditAs(actor: { userId: string | null; organisationId: string; databaseConfigId?: string; onBehalfOf?: string }, input: AuditInput) {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{ category: "change", action: input.action, outcome: input.outcome ?? "success", targetType: "managed_action", targetId: input.targetId, metadata: input.metadata },
		{
			actorType: actor.userId ? "user" : "system",
			...(actor.userId ? { actorId: actor.userId } : {}),
			organisationId: actor.organisationId,
			...(actor.databaseConfigId ? { databaseConfigId: actor.databaseConfigId } : {}),
			...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
		}
	).catch((err: unknown) => consoleLog(`Managed action audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

/** What the audit log keeps about an action: its kind and target, never a secret. */
export function auditParams(params: ActionParams | null): Record<string, unknown> {
	if (!params) return {};
	if (params.kind === "block_address") return { kind: params.kind, address: params.address };
	if (params.kind === "virtual_patch") return { kind: params.kind, advisory: params.advisory, asset: params.asset, layer: params.layer };
	if (params.kind === "route_waf_block") return { kind: params.kind, route: params.route };
	return { kind: params.kind, kid: params.kid };
}

// ----------------------------------------------------------------- reading

export async function listActions(organisationId: string, options: { status?: string | null; findingId?: string | null } = {}): Promise<ActionRow[]> {
	const prisma = await db();
	const status = options.status && (ACTION_STATUSES as readonly string[]).includes(options.status) ? options.status : null;
	const rows = await prisma.managedActionRequest.findMany({
		where: { organisationId, ...(status ? { status } : {}), ...(options.findingId ? { findingId: options.findingId } : {}) },
		orderBy: { createdAt: "desc" },
		take: 200,
		select: SELECT,
	});
	return rows.map(rowOf);
}

async function stored(organisationId: string, id: string): Promise<Stored> {
	const prisma = await db();
	const row = await prisma.managedActionRequest.findFirst({ where: { id, organisationId }, select: SELECT });
	if (!row) throw new ManagedError(getMessage().MANAGED_ACTION_NOT_FOUND, 404);
	return row;
}

/** An environment of the organisation, or a 404. */
export async function ownEnvironment(organisationId: string, databaseConfigId: string) {
	const { environmentOf } = await import("@/lib/platform/response-rules/store");
	const env = await environmentOf(databaseConfigId);
	if (!env || env.organisationId !== organisationId) throw new ManagedError(getMessage().MANAGED_FINDING_INVALID_ENVIRONMENT, 404);
	return env;
}

// --------------------------------------------------------------- proposing

/** SHIELD: managed relay — userId is null when the request came through the relay from the operator console (its staff have no account here). */
export type ProviderAuthor = { userId: string | null; name: string; providerKey: string; grantId: string | null };

async function notify(organisationId: string, databaseConfigId: string, row: ActionRow, title: string, severity: "info" | "warning") {
	try {
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		await emitAlertEvent({
			organisationId,
			databaseConfigId,
			kind: "managed.action",
			severity,
			title,
			link: `/alerts/findings?action=${row.id}`,
			dedupeKey: `managed.action:${row.id}:${row.status}`,
			attributes: { kind: row.kind, source: row.source, status: row.status },
		});
	} catch (err) {
		consoleLog(`Managed action alert not raised: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
}

/**
 * A provider asks for an action about one of the organisation's findings.
 * The environment is the request's, else the finding's; both, when given,
 * must agree and be the organisation's. Counts as the provider's first
 * response to the finding.
 */
export async function createActionRequest(organisationId: string, author: ProviderAuthor, input: ActionRequestInput, now = new Date()): Promise<ActionRow> {
	const m = getMessage();
	const prisma = await db();
	const finding = await prisma.managedFinding.findFirst({ where: { id: input.findingId, organisationId }, select: { id: true, databaseConfigId: true } });
	if (!finding) throw new ManagedError(m.MANAGED_FINDING_NOT_FOUND, 404);
	if (input.databaseConfigId && finding.databaseConfigId && input.databaseConfigId !== finding.databaseConfigId) throw new ManagedError(m.MANAGED_ACTION_ENVIRONMENT_MISMATCH, 400);
	const databaseConfigId = input.databaseConfigId ?? finding.databaseConfigId;
	if (!databaseConfigId) throw new ManagedError(m.MANAGED_ACTION_ENVIRONMENT_REQUIRED, 400);
	await ownEnvironment(organisationId, databaseConfigId);
	const created = await prisma.managedActionRequest.create({
		data: {
			organisationId,
			databaseConfigId,
			providerGrantId: author.grantId,
			providerKey: author.providerKey,
			findingId: finding.id,
			source: "request",
			kind: input.params.kind,
			params: input.params as unknown as Prisma.InputJsonValue,
			reason: input.reason,
			impact: input.impact,
			durationMinutes: input.durationMinutes,
			status: "pending",
			requestedByUserId: author.userId,
			requestedByName: author.name.slice(0, 200),
			expiresAt: requestExpiry(now),
		},
		select: SELECT,
	});
	const { recordFirstResponse } = await import("@/lib/managed/findings");
	await recordFirstResponse(organisationId, finding.id, null, now).catch(() => false);
	const row = rowOf(created);
	await auditAsCaller({ action: "managed.action.request", targetId: row.id, metadata: { tenantId: databaseConfigId, findingId: finding.id, provider: author.providerKey, ...auditParams(input.params), durationMinutes: input.durationMinutes } });
	await notify(organisationId, databaseConfigId, row, m.MANAGED_ACTION_ALERT_REQUEST(row.providerName, row.what), "warning");
	return row;
}

// --------------------------------------------------------------- running

type RunActor = { userId: string; organisationId: string; databaseConfigId: string };

/**
 * Runs a claimed action (status RUNNING) as `actor`, and records how it went:
 * executed with its undo and revert time, or failed with the reason. The
 * acting admin must still belong to the environment and hold the console
 * route's permission for the action.
 */
export async function runClaimed(row: Stored, actor: RunActor, options: { request?: Request; requester: string; now: Date }): Promise<Stored> {
	const m = getMessage();
	const prisma = await db();
	const params = paramsOf(row.kind, row.params);
	const fail = async (reason: string) => {
		const failed = await prisma.managedActionRequest.update({ where: { id: row.id }, data: { status: "failed", failureReason: reason.slice(0, 120), executedAsUserId: actor.userId }, select: SELECT });
		await auditAs({ userId: actor.userId, organisationId: actor.organisationId, databaseConfigId: actor.databaseConfigId }, { action: "managed.action.execute", targetId: row.id, outcome: "failed", metadata: { tenantId: row.databaseConfigId, requestedBy: options.requester, source: row.source, reason, ...auditParams(params) } });
		return failed;
	};
	if (!params) return fail("invalid_params");
	const principal = await actingPrincipal(actor.userId, row.databaseConfigId);
	if (!principal) return fail("authority_lapsed");
	if (missingPermission(principal, params)) return fail("permission");
	const { environmentOf } = await import("@/lib/platform/response-rules/store");
	const env = await environmentOf(row.databaseConfigId);
	if (!env || env.organisationId !== row.organisationId) return fail("environment");
	let outcome;
	try {
		outcome = await executeAction({ env, asUserId: actor.userId, principal, now: options.now, comment: m.MANAGED_ACTION_CHANGE_COMMENT(row.id, row.reason.slice(0, 200)), request: options.request }, params);
	} catch (err) {
		consoleLog(`Managed action ${row.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return fail("error");
	}
	if (!outcome.ok) return fail(outcome.reason);
	const revertAt = row.durationMinutes && outcome.undo.changed ? new Date(options.now.getTime() + row.durationMinutes * 60_000) : null;
	const executed = await prisma.managedActionRequest.update({
		where: { id: row.id },
		data: { status: "executed", executedAt: options.now, executedAsUserId: actor.userId, undo: outcome.undo as unknown as Prisma.InputJsonValue, result: { changed: outcome.changed }, revertAt, failureReason: null },
		select: SELECT,
	});
	await auditAs(
		{ userId: actor.userId, organisationId: actor.organisationId, databaseConfigId: actor.databaseConfigId },
		{ action: "managed.action.execute", targetId: row.id, metadata: { tenantId: row.databaseConfigId, requestedBy: options.requester, source: row.source, playbookId: row.playbookId, changed: outcome.changed, revertAt: revertAt?.toISOString() ?? null, ...auditParams(params) } }
	);
	return executed;
}

const requesterOf = (row: Pick<Stored, "providerKey" | "requestedByUserId">) => `provider:${row.providerKey}${row.requestedByUserId ? `:${row.requestedByUserId}` : ""}`;

/**
 * The organisation approves a pending request: it runs now, as the approver.
 * Refused, without running, when the approver may not take that action in
 * its environment, when it has lapsed or when somebody decided it first.
 */
export async function approveAction(organisationId: string, id: string, approverUserId: string, note: string | null, options: { request?: Request; now?: Date } = {}): Promise<ActionRow> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const prisma = await db();
	const row = await stored(organisationId, id);
	if (row.status === "pending" && row.expiresAt.getTime() <= now.getTime()) {
		await expireOne(row, now);
		throw new ManagedError(m.MANAGED_ACTION_EXPIRED, 409);
	}
	if (row.status !== "pending") throw new ManagedError(m.MANAGED_ACTION_ALREADY_DECIDED, 409);
	const params = paramsOf(row.kind, row.params);
	const principal = await actingPrincipal(approverUserId, row.databaseConfigId);
	const missing = !principal ? "membership" : params ? missingPermission(principal, params) : "invalid";
	if (missing) throw new ManagedError(m.MANAGED_ACTION_APPROVER_FORBIDDEN, 403);
	const claimed = await prisma.managedActionRequest.updateMany({
		where: { id, organisationId, status: "pending", expiresAt: { gt: now } },
		data: { status: RUNNING, decidedByUserId: approverUserId, decidedAt: now, decisionNote: note },
	});
	if (!claimed.count) throw new ManagedError(m.MANAGED_ACTION_ALREADY_DECIDED, 409);
	await auditAsCaller({ action: "managed.action.approve", targetId: id, metadata: { tenantId: row.databaseConfigId, requestedBy: requesterOf(row), noted: !!note, ...auditParams(params) } });
	const ran = await runClaimed({ ...row, status: RUNNING }, { userId: approverUserId, organisationId, databaseConfigId: row.databaseConfigId }, { request: options.request, requester: requesterOf(row), now });
	return rowOf(ran);
}

/** The organisation declines a pending request; nothing runs. */
export async function declineAction(organisationId: string, id: string, userId: string, note: string | null, now = new Date()): Promise<ActionRow> {
	const m = getMessage();
	const prisma = await db();
	const row = await stored(organisationId, id);
	if (row.status === "pending" && row.expiresAt.getTime() <= now.getTime()) {
		await expireOne(row, now);
		throw new ManagedError(m.MANAGED_ACTION_EXPIRED, 409);
	}
	const updated = await prisma.managedActionRequest.updateMany({
		where: { id, organisationId, status: "pending" },
		data: { status: "declined", decidedByUserId: userId, decidedAt: now, decisionNote: note },
	});
	if (!updated.count) throw new ManagedError(m.MANAGED_ACTION_ALREADY_DECIDED, 409);
	await auditAsCaller({ action: "managed.action.decline", targetId: id, metadata: { tenantId: row.databaseConfigId, requestedBy: requesterOf(row), noted: !!note, ...auditParams(paramsOf(row.kind, row.params)) } });
	return rowOf(await stored(organisationId, id));
}

/**
 * Undoes an executed action: by hand (`userId`, who must be able to take it
 * themselves) or on its own at revertAt (`userId` null: as whoever it ran
 * as). Puts back exactly what the action changed and nothing else.
 */
export async function undoExecuted(organisationId: string, id: string, userId: string | null, options: { now?: Date; request?: Request } = {}): Promise<ActionRow> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const prisma = await db();
	const row = await stored(organisationId, id);
	const undo = undoRecordOf(row.undo);
	const params = paramsOf(row.kind, row.params);
	if (row.status !== "executed" || !undo || !params) throw new ManagedError(m.MANAGED_ACTION_NOT_UNDOABLE, 409);
	const asUserId = userId ?? row.executedAsUserId;
	if (!asUserId) throw new ManagedError(m.MANAGED_ACTION_NOT_UNDOABLE, 409);
	const principal = await actingPrincipal(asUserId, row.databaseConfigId);
	if (!principal || missingPermission(principal, params)) {
		if (userId) throw new ManagedError(m.MANAGED_ACTION_APPROVER_FORBIDDEN, 403);
	}
	const claimed = await prisma.managedActionRequest.updateMany({ where: { id, organisationId, status: "executed" }, data: { status: UNDOING } });
	if (!claimed.count) throw new ManagedError(m.MANAGED_ACTION_NOT_UNDOABLE, 409);
	const { environmentOf } = await import("@/lib/platform/response-rules/store");
	const env = await environmentOf(row.databaseConfigId);
	const actor = { userId, organisationId, databaseConfigId: row.databaseConfigId };
	const auditAction = userId ? "managed.action.undo" : "managed.action.revert";
	let outcome: { ok: true; changed: boolean } | { ok: false; reason: string };
	if (!env || !principal || missingPermission(principal, params)) outcome = { ok: false, reason: !principal ? "authority_lapsed" : !env ? "environment" : "permission" };
	else {
		try {
			outcome = await undoAction({ env, asUserId, principal, now, comment: m.MANAGED_ACTION_UNDO_COMMENT(row.id), request: options.request }, undo as UndoRecord);
		} catch (err) {
			consoleLog(`Managed action undo ${row.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			outcome = { ok: false, reason: "error" };
		}
	}
	if (!outcome.ok) {
		// Still executed: it can be undone again, by hand or on the next sweep.
		await prisma.managedActionRequest.update({ where: { id }, data: { status: "executed", failureReason: `undo_${outcome.reason}`.slice(0, 120), ...(userId ? {} : { revertAt: new Date(now.getTime() + 15 * 60_000) }) } });
		await auditAs(actor, { action: auditAction, targetId: id, outcome: "failed", metadata: { tenantId: row.databaseConfigId, reason: outcome.reason, ...auditParams(params) } });
		throw new ManagedError(m.MANAGED_ACTION_UNDO_FAILED, 409);
	}
	const done = await prisma.managedActionRequest.update({
		where: { id },
		data: { status: userId ? "undone" : "reverted", undoneAt: now, undoneByUserId: userId, failureReason: null },
		select: SELECT,
	});
	await auditAs(actor, { action: auditAction, targetId: id, metadata: { tenantId: row.databaseConfigId, changed: outcome.changed, requestedBy: requesterOf(row), ...auditParams(params) } });
	return rowOf(done);
}

// ------------------------------------------------------------------ sweep

async function expireOne(row: Pick<Stored, "id" | "organisationId" | "databaseConfigId" | "kind" | "params" | "providerKey" | "requestedByUserId">, now: Date): Promise<boolean> {
	const prisma = await db();
	const updated = await prisma.managedActionRequest.updateMany({ where: { id: row.id, status: "pending", expiresAt: { lte: now } }, data: { status: "expired" } });
	if (!updated.count) return false;
	await auditAs({ userId: null, organisationId: row.organisationId, databaseConfigId: row.databaseConfigId }, { action: "managed.action.expire", targetId: row.id, metadata: { tenantId: row.databaseConfigId, requestedBy: requesterOf(row), ...auditParams(paramsOf(row.kind, row.params)) } });
	return true;
}

/**
 * Lapses requests nobody decided within 72 hours, and undoes timed actions
 * whose time is up (a playbook's longest duration, or the request's). Safe
 * on several workers: every row is claimed before it changes.
 */
export async function sweepManagedActions(now = new Date()): Promise<{ expired: number; reverted: number }> {
	const prisma = await db();
	let expired = 0;
	let reverted = 0;
	const lapsed = await prisma.managedActionRequest.findMany({ where: { status: "pending", expiresAt: { lte: now } }, select: SELECT, take: 200 });
	for (const row of lapsed) if (await expireOne(row, now)) expired += 1;
	const due = await prisma.managedActionRequest.findMany({ where: { status: "executed", revertAt: { lte: now } }, select: { id: true, organisationId: true }, take: 100 });
	for (const row of due) {
		try {
			await undoExecuted(row.organisationId, row.id, null, { now });
			reverted += 1;
		} catch (err) {
			if (!(err instanceof ManagedError)) consoleLog(`Managed action revert failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	}
	return { expired, reverted };
}

export { RUNNING as ACTION_RUNNING, SELECT as ACTION_SELECT, type Stored as StoredAction };
