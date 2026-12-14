import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { parseEvidence } from "../findings";
import { CHECK_KINDS, isCheckKind, type CheckKind, type ChecksStatusView, type CheckScanView, type SavingsView } from "../types";
import { ALL_CHECKS, describeCheck } from "./registry";

// What the Findings inbox shows about the checks: when they last ran, the
// cost findings' savings, and when "Run checks now" may next be used. The
// savings total is exported on its own for the executive page.

/** "Run checks now" waits this long after any scan of the environment started. */
export const MANUAL_COOLDOWN_MS = 10 * 60_000;

const MAX_COST_FINDINGS = 500;

/**
 * The monthly saving the open cost findings in this environment estimate,
 * as the sum of their ranges' low and high ends. Dismissed and resolved
 * findings are not counted. Mixed currencies are not converted: the total is
 * in the most common one and the others are left out of it.
 */
export async function monthlySavings(databaseConfigId: string): Promise<SavingsView> {
	const rows = await prisma.analystFinding.findMany({
		where: { databaseConfigId, kind: "cost", sourceType: "check", status: { in: ["new", "acknowledged"] } },
		select: { evidence: true },
		take: MAX_COST_FINDINGS,
	});
	const estimates = rows.map((r) => parseEvidence(r.evidence).estimate).filter((e): e is NonNullable<typeof e> => !!e);
	const byCurrency = new Map<string, number>();
	for (const e of estimates) byCurrency.set(e.currency, (byCurrency.get(e.currency) ?? 0) + 1);
	const currency = Array.from(byCurrency.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "USD";
	const counted = estimates.filter((e) => e.currency === currency);
	const round = (v: number) => Math.round(v * 100) / 100;
	return {
		monthlyLow: round(counted.reduce((sum, e) => sum + e.monthlyLow, 0)),
		monthlyHigh: round(counted.reduce((sum, e) => sum + e.monthlyHigh, 0)),
		currency,
		findings: counted.length,
	};
}

function scanView(row: NonNullable<Awaited<ReturnType<typeof prisma.analystCheckScan.findUnique>>>, now: Date): CheckScanView {
	const summary = (row.summary && typeof row.summary === "object" ? row.summary : {}) as Record<string, unknown>;
	const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
	return {
		startedAt: row.lastStartedAt?.toISOString() ?? null,
		finishedAt: row.lastFinishedAt?.toISOString() ?? null,
		outcome: row.lastOutcome ?? null,
		trigger: row.lastTrigger ?? null,
		running: !!row.lockedUntil && row.lockedUntil.getTime() > now.getTime(),
		raised: n(summary.raised) + n(summary.reopened),
		resolved: n(summary.resolved),
		failedChecks: Array.isArray(summary.failedChecks) ? summary.failedChecks.filter((s): s is string => typeof s === "string") : [],
	};
}

/** When a manual run may next start, or null when it may now. */
export function nextManualRun(lastStartedAt: Date | null | undefined, now: Date): Date | null {
	if (!lastStartedAt) return null;
	const next = lastStartedAt.getTime() + MANUAL_COOLDOWN_MS;
	return next > now.getTime() ? new Date(next) : null;
}

export async function checksStatus(databaseConfigId: string, canManage: boolean, now = new Date()): Promise<ChecksStatusView> {
	const [row, savings] = await Promise.all([prisma.analystCheckScan.findUnique({ where: { databaseConfigId } }), monthlySavings(databaseConfigId)]);
	return {
		lastScan: row ? scanView(row, now) : null,
		savings,
		canManage,
		nextManualRunAt: nextManualRun(row?.lastStartedAt, now)?.toISOString() ?? null,
		checks: ALL_CHECKS.map((c) => ({ id: c.id, kind: c.kind, title: describeCheck(c.id).title })),
	};
}

/** The request's kinds, or why it is refused. Unknown fields are refused, not ignored. */
export function parseRunRequest(input: unknown): [string | null, CheckKind[] | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.ANALYST_CHECKS_INVALID_REQUEST, null];
	const raw = input as Record<string, unknown>;
	if (Object.keys(raw).some((k) => k !== "kind")) return [m.ANALYST_CHECKS_INVALID_REQUEST, null];
	if (raw.kind === undefined) return [null, [...CHECK_KINDS]];
	if (!isCheckKind(raw.kind)) return [m.ANALYST_CHECKS_INVALID_KIND, null];
	return [null, [raw.kind]];
}

