import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { maskText } from "@/lib/platform/retention/sensitive";
import { lockAgent, lockPolicy, type Tx } from "@/lib/platform/agent-authorization/lock";
import { keyedHash } from "../oauth";
import { canonicalJson } from "../approvals/requests";
import { isCountLimit, valueAt, windowStart, type ActionPolicy, type Limit } from "./policies";
import type { ProtectMode } from "./mode";

// SHIELD: Shield Protect — the action ledger and the reservation step.
//
// One row per tool call the gateway decided. A refused call is recorded as
// denied (best effort: a denial never depends on the record). A call that
// may run is recorded as executing before it runs, in the same transaction
// that uses up its approval and reserves its share of any cumulative limit,
// under the agent's lock (and the policy's, for a limit shared across
// agents) — so two calls at once cannot both fit under a limit only one fits
// under, two retries cannot both use one approval, and
// in enforced mode a call whose evidence cannot be written does not run.
// After the call the row is finished: succeeded, failed, or unknown when
// the gateway cannot tell whether the downstream acted (a timeout after the
// request was sent). Finishing a row never re-runs anything: an outcome that
// cannot be written is logged, the side effect stands, and the row is
// reconciled by a person later.
//
// Names, codes and digests only: never arguments, results or raw errors.

export const ACTION_STATUSES = ["denied", "awaiting_approval", "executing", "succeeded", "failed", "unknown"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];
export const ERROR_CODES = ["timeout", "http_error", "mcp_error", "network", "downstream_denied", "internal"] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type ActionBase = {
	tenantId: string;
	agentId: string;
	agentName: string;
	sessionId: string;
	/** SHIELD: agents to apps — the app the call came from, as stated (X-Shield360-App). */
	appName?: string;
	tool: string;
	resourceKind: string;
	resourceId: string;
	action: string;
	argsDigest: string;
	argsBytes: number;
	mode: ProtectMode;
	policyVersion: string;
	decisionId: string | null;
	policyId: string | null;
};

export type ActionView = {
	id: string;
	agentId: string;
	agentName: string;
	sessionId: string;
	tool: string;
	resourceKind: string;
	resourceId: string;
	action: string;
	argsDigest: string;
	mode: ProtectMode;
	status: ActionStatus;
	enforced: boolean;
	reasonCodes: string[];
	decisionId: string | null;
	policyVersion: string;
	policyId: string | null;
	approvalId: string | null;
	errorCode: string;
	errorSummary: string;
	startedAt: string | null;
	finishedAt: string | null;
	durationMs: number;
	reconciledAt: string | null;
	reconciledByUserId: string | null;
	reconcileNote: string;
	createdAt: string;
};

/** A keyed digest of the canonical arguments: the same call digests the same, and nothing about the arguments can be read back. */
export function argsDigest(tenantId: string, agentId: string, tool: string, canonical: Record<string, unknown>): string {
	return keyedHash("gateway-action-args", `${tenantId}\u0000${agentId}\u0000${tool}\u0000${canonicalJson(canonical)}`);
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function toActionView(row: Record<string, unknown> & { createdAt: Date }): ActionView {
	const r = row as unknown as Record<string, never>;
	return {
		id: r.id,
		agentId: r.agentId,
		agentName: r.agentName ?? "",
		sessionId: r.sessionId ?? "",
		tool: r.tool,
		resourceKind: r.resourceKind ?? "",
		resourceId: r.resourceId ?? "",
		action: r.action ?? "",
		argsDigest: r.argsDigest ?? "",
		mode: r.mode,
		status: r.status,
		enforced: r.enforced ?? true,
		reasonCodes: Array.isArray(r.reasonCodes) ? r.reasonCodes : [],
		decisionId: r.decisionId ?? null,
		policyVersion: r.policyVersion ?? "",
		policyId: r.policyId ?? null,
		approvalId: r.approvalId ?? null,
		errorCode: r.errorCode ?? "",
		errorSummary: r.errorSummary ?? "",
		startedAt: iso(r.startedAt),
		finishedAt: iso(r.finishedAt),
		durationMs: r.durationMs ?? 0,
		reconciledAt: iso(r.reconciledAt),
		reconciledByUserId: r.reconciledByUserId ?? null,
		reconcileNote: r.reconcileNote ?? "",
		createdAt: row.createdAt.toISOString(),
	};
}

function data(base: ActionBase) {
	return {
		databaseConfigId: base.tenantId,
		agentId: base.agentId,
		agentName: base.agentName.slice(0, 100),
		sessionId: base.sessionId.slice(0, 200),
		appName: (base.appName ?? "").slice(0, 100),
		tool: base.tool.slice(0, 300),
		resourceKind: base.resourceKind.slice(0, 32),
		resourceId: base.resourceId.slice(0, 64),
		action: base.action.slice(0, 16),
		argsDigest: base.argsDigest,
		argsBytes: base.argsBytes,
		mode: base.mode,
		policyVersion: base.policyVersion.slice(0, 32),
		decisionId: base.decisionId,
		policyId: base.policyId,
	};
}

const codes = (reasons: string[]) => Array.from(new Set(reasons.map((r) => r.slice(0, 120)))).slice(0, 20);

/** Records a call that did not run. Best effort: the refusal stands whether or not the row is written. */
export async function recordRefused(base: ActionBase, status: "denied" | "awaiting_approval", reasons: string[], extra: { approvalId?: string | null } = {}, now = new Date()): Promise<string | null> {
	try {
		const row = await prisma.gatewayAction.create({ data: { ...data(base), status, enforced: true, reasonCodes: codes(reasons), approvalId: extra.approvalId ?? null, createdAt: now }, select: { id: true } });
		// SHIELD: AI Defense — a refusal (injection, sequence, limit) re-checks the agent's rogue score. Never awaited.
		void import("@/lib/platform/rogue/trigger").then((mod) => mod.noteAgentActivity(base.tenantId, base.agentId)).catch(() => undefined);
		return row.id;
	} catch (error) {
		consoleLog(`Shield Protect: a refused action could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		return null;
	}
}

export class LimitExceeded extends Error {
	constructor(readonly limit: Limit, readonly key: string, readonly used: number, readonly asked: number) {
		super(`limit ${key} exceeded`);
	}
}

export class ApprovalUnavailable extends Error {
	constructor(readonly code: "stale" | "consumed" | "missing") {
		super(`approval ${code}`);
	}
}

export type ReserveInput = {
	base: ActionBase;
	/** Findings that were recorded but did not stop the call (observe / warn). */
	observed: string[];
	canonical: Record<string, unknown>;
	/** The deciding policy (allow, or require_approval once approved), for its limits. */
	policy: ActionPolicy | null;
	/** A consumed-on-run approval, bound to the policy version the call is decided under. */
	approval: { id: string; policyVersion: string } | null;
	/** True when the limits are counted but do not refuse (observe / warn). */
	limitsObserveOnly: boolean;
};

export type Reserved = { actionId: string; limitFindings: string[] };

/**
 * Under the agent's lock, in one transaction: every cumulative limit of the
 * allowing policy is checked against what is already reserved in its window
 * and this call's share reserved; the approval, if one is needed, is used
 * up — only when it was asked under the same policy version; and the action
 * is written as executing. Throws LimitExceeded, ApprovalUnavailable, or
 * whatever the database threw: in every case nothing runs.
 */
export async function reserveAndOpen(input: ReserveInput, now = new Date()): Promise<Reserved> {
	const { base } = input;
	return prisma.$transaction(async (tx) => {
		await lockAgent(tx, base.agentId);
		// A limit shared across agents needs the policy's lock too: two agents hold different agent locks.
		if (input.policy?.limits.some((l) => l.scope === "policy")) await lockPolicy(tx, input.policy.id);
		const limitFindings: string[] = [];
		const reservations: { policyId: string; limitKey: string; scope: string; amount: number }[] = [];
		if (input.policy) {
			for (let index = 0; index < input.policy.limits.length; index++) {
				const limit = input.policy.limits[index];
				// A count limit reserves one call; a sum limit the amount the call states.
				const raw = isCountLimit(limit) ? 1 : readAmount(input.canonical, limit.path);
				const key = `${input.policy.id}:${index}`;
				// A limit on an amount the call does not state is a limit it cannot be held to.
				if (raw === null) {
					if (!input.limitsObserveOnly) throw new LimitExceeded(limit, key, 0, Number.NaN);
					limitFindings.push(`limit:${limit.window}:unknown_amount`);
					continue;
				}
				const used = await reservedInWindow(tx, base.tenantId, input.policy.id, key, limit, base.agentId, now);
				if (used + raw > limit.max) {
					if (!input.limitsObserveOnly) throw new LimitExceeded(limit, key, used, raw);
					limitFindings.push(limitReason(limit));
				}
				reservations.push({ policyId: input.policy.id, limitKey: key, scope: limit.scope, amount: raw });
			}
		}
		if (input.approval) {
			const { count } = await tx.gatewayApproval.updateMany({
				where: { id: input.approval.id, databaseConfigId: base.tenantId, agentId: base.agentId, status: "approved", expiresAt: { gt: now }, policyVersion: input.approval.policyVersion },
				data: { status: "used", usedAt: now },
			});
			if (count !== 1) {
				const row = await tx.gatewayApproval.findFirst({ where: { id: input.approval.id, databaseConfigId: base.tenantId }, select: { status: true, policyVersion: true } });
				if (row && row.status === "approved" && row.policyVersion !== input.approval.policyVersion) {
					await tx.gatewayApproval.updateMany({ where: { id: input.approval.id, status: "approved" }, data: { status: "stale" } });
					throw new ApprovalUnavailable("stale");
				}
				throw new ApprovalUnavailable(row ? "consumed" : "missing");
			}
		}
		const action = await tx.gatewayAction.create({
			data: {
				...data(base),
				status: "executing",
				enforced: input.observed.length === 0 && limitFindings.length === 0,
				reasonCodes: codes([...input.observed, ...limitFindings]),
				approvalId: input.approval?.id ?? null,
				startedAt: now,
				createdAt: now,
			},
			select: { id: true },
		});
		if (input.approval) await tx.gatewayApproval.updateMany({ where: { id: input.approval.id }, data: { usedByActionId: action.id } });
		for (const r of reservations) {
			await tx.gatewayActionReservation.create({ data: { databaseConfigId: base.tenantId, agentId: base.agentId, actionId: action.id, policyId: r.policyId, limitKey: r.limitKey, scope: r.scope, amount: r.amount, released: false, createdAt: now } });
		}
		return { actionId: action.id, limitFindings };
	});
}

/** The ledger reason for a limit that refused (or would have): calls counted, or an amount summed. */
export function limitReason(limit: Limit): string {
	return isCountLimit(limit) ? `limit:calls:${limit.window}` : `limit:${limit.window}`;
}

function readAmount(canonical: Record<string, unknown>, path: string): number | null {
	const v = valueAt(canonical, path);
	if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
	if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) && Number(v) >= 0) return Number(v);
	return null;
}

type ReservationReader = { gatewayActionReservation: Pick<typeof prisma.gatewayActionReservation, "aggregate"> };

/** What is reserved against one limit in the current window: per agent, or across the policy. */
export async function reservedInWindow(db: ReservationReader, tenantId: string, policyId: string, limitKey: string, limit: Limit, agentId: string, now: Date): Promise<number> {
	const since = windowStart(limit.window, now);
	const sum = await db.gatewayActionReservation.aggregate({
		where: { databaseConfigId: tenantId, policyId, limitKey, released: false, createdAt: { gte: since }, ...(limit.scope === "agent" ? { agentId } : {}) },
		_sum: { amount: true },
	});
	return sum._sum.amount ?? 0;
}

/** How an error is classed and summarised for the ledger: a code, and a short masked line. */
export function classifyError(error: unknown): { code: ErrorCode; summary: string } {
	const message = error instanceof Error ? error.message : String(error ?? "");
	const name = error instanceof Error ? error.name : "";
	const lower = message.toLowerCase();
	let code: ErrorCode = "internal";
	if (lower.includes("timed out") || lower.includes("timeout") || lower.includes("did not answer in time") || name === "AbortError") code = "timeout";
	else if (/^http \d{3}/i.test(message) || name === "GatewayHttpError") code = "http_error";
	else if (lower.includes("econnrefused") || lower.includes("enotfound") || lower.includes("fetch failed") || lower.includes("network") || lower.includes("socket")) code = "network";
	else if (name === "McpError" || lower.includes("mcp")) code = "mcp_error";
	else if (name === "DocumentAccessDenied" || lower.includes("denied") || lower.includes("forbidden")) code = "downstream_denied";
	const summary = maskText(message.replace(/[\u0000-\u001f\u007f]/g, " ")).slice(0, 200);
	return { code, summary };
}

/** Finishes an executing action. Never throws, never re-runs: a row that cannot be finished is logged. */
export async function finishAction(
	actionId: string | null,
	// SHIELD: gateway data protection — findings only the result could show (sensitive data in it), added to the action's reasons.
	outcome: { status: "succeeded" | "failed" | "unknown"; error?: unknown; durationMs: number; findings?: string[] },
	now = new Date()
): Promise<void> {
	if (!actionId) return;
	const classified = outcome.error !== undefined ? classifyError(outcome.error) : null;
	const findings = outcome.findings?.length ? codes(outcome.findings) : [];
	try {
		await prisma.gatewayAction.updateMany({
			where: { id: actionId, status: "executing" },
			data: {
				status: outcome.status,
				finishedAt: now,
				durationMs: Math.max(0, Math.round(outcome.durationMs)),
				errorCode: classified?.code ?? "",
				errorSummary: classified?.summary ?? "",
				...(findings.length ? { reasonCodes: { push: findings } } : {}),
			},
		});
	} catch (error) {
		consoleLog(`Shield Protect: action ${actionId} finished ${outcome.status} but the outcome could not be recorded: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
	}
}

export const RECONCILE_OUTCOMES = ["succeeded", "failed", "not_executed"] as const;
export type ReconcileOutcome = (typeof RECONCILE_OUTCOMES)[number];

/**
 * A person settles an action the gateway could not: unknown (a timeout after
 * the request went out) or still executing after a crash. "not_executed"
 * releases its reservations, since the amount never left.
 */
export async function reconcileAction(tenantId: string, actionId: string, outcome: ReconcileOutcome, userId: string, note: string, now = new Date()): Promise<ActionView | null> {
	const row = await prisma.gatewayAction.findFirst({ where: { id: actionId, databaseConfigId: tenantId } });
	if (!row || !["unknown", "executing"].includes(row.status)) return null;
	const status = outcome === "not_executed" ? "failed" : outcome;
	const { count } = await prisma.gatewayAction.updateMany({
		where: { id: actionId, status: row.status },
		data: { status, reconciledAt: now, reconciledByUserId: userId, reconcileNote: note.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500), finishedAt: row.finishedAt ?? now, errorCode: outcome === "not_executed" ? "network" : row.errorCode },
	});
	if (count !== 1) return null;
	if (outcome === "not_executed") await prisma.gatewayActionReservation.updateMany({ where: { actionId, databaseConfigId: tenantId }, data: { released: true } });
	const saved = await prisma.gatewayAction.findFirst({ where: { id: actionId, databaseConfigId: tenantId } });
	return saved ? toActionView(saved as never) : null;
}

/** Actions executing for longer than this with no outcome are shown as needing reconciliation. */
export const STALE_EXECUTING_MS = 10 * 60_000;

export async function listActions(tenantId: string, options: { agentId?: string; status?: ActionStatus; limit?: number } = {}): Promise<ActionView[]> {
	const rows = await prisma.gatewayAction.findMany({
		where: { databaseConfigId: tenantId, ...(options.agentId ? { agentId: options.agentId } : {}), ...(options.status ? { status: options.status } : {}) },
		orderBy: { createdAt: "desc" },
		take: Math.min(500, Math.max(1, options.limit ?? 200)),
	});
	return rows.map((r) => toActionView(r as never));
}

/** Actions a person must settle: unknown outcomes, and executions that never finished. */
export async function unsettledActions(tenantId: string, now = new Date()): Promise<ActionView[]> {
	const rows = await prisma.gatewayAction.findMany({
		where: { databaseConfigId: tenantId, OR: [{ status: "unknown" }, { status: "executing", startedAt: { lt: new Date(now.getTime() - STALE_EXECUTING_MS) } }] },
		orderBy: { createdAt: "desc" },
		take: 200,
	});
	return rows.map((r) => toActionView(r as never));
}

export type ActionCounts = Record<ActionStatus, number>;

export async function actionCounts(tenantId: string, since: Date): Promise<ActionCounts> {
	const groups = await prisma.gatewayAction.groupBy({ by: ["status"], where: { databaseConfigId: tenantId, createdAt: { gte: since } }, _count: { _all: true } });
	const out: ActionCounts = { denied: 0, awaiting_approval: 0, executing: 0, succeeded: 0, failed: 0, unknown: 0 };
	for (const g of groups) if ((ACTION_STATUSES as readonly string[]).includes(g.status)) out[g.status as ActionStatus] = (g._count as { _all: number })._all;
	return out;
}

export type { Tx };
