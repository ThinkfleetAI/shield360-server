import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { Pseudonymiser } from "../privacy";
import { getAnalystSettings } from "../settings";
import { CHECK_KINDS, type CheckKind } from "../types";
import { EXPLAINED_KINDS, explainFinding, MAX_EXPLANATIONS_PER_SCAN } from "./explain";
import { checksOf, type AnyCheck } from "./registry";
import { reconcileFindings, type StoredHit } from "./store";
import { createMemo, DAY_MS, MAX_HITS_PER_CHECK, windowFor, type CheckContext, type CheckHit } from "./types";

// One scan of one environment: every check of the kinds asked for (the
// auditor, the cost finder, the story pass, behaviour drift, policy tuning and
// the unknown-AI classification), each on
// its own — a check whose query fails or times out is recorded as failed and
// the others carry on, and its open findings are left as they are rather than
// resolved — then the findings reconciled, then (with the analyst on) a few
// explanations (for the story pass, its stories' narratives). A lease on the
// environment's scan row keeps two scans of it from overlapping.
//
// A check with a cadence (drift: weekly) runs on schedule only when its last
// clean run is that old; when each check last ran cleanly is kept in the scan
// row's summary. A check that records what happened (autoResolve: false)
// never resolves its earlier findings.

export const SCAN_LEASE_MS = 15 * 60_000;
export const CHECK_TIMEOUT_MS = 60_000;

export type ScanSummary = {
	checks: number;
	failedChecks: string[];
	raised: number;
	refreshed: number;
	reopened: number;
	suppressed: number;
	resolved: number;
	explained: number;
	/** Checks not due on this scheduled scan (their cadence). */
	skipped: string[];
};

export type ScanResult = { ok: true; summary: ScanSummary } | { ok: false; reason: "busy" | "error" };

export type ScanTarget = { organisationId: string; projectId: string; databaseConfigId: string };

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(Object.assign(new Error("The check timed out."), { name: "TimeoutError" })), ms);
	});
	return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;

/** The hits worth keeping when a check finds too many: the most money, then the most severe. */
export function topHits(check: AnyCheck, hits: CheckHit[], max = MAX_HITS_PER_CHECK): CheckHit[] {
	return [...hits]
		.sort(
			(a, b) =>
				(b.estimate?.monthlyHigh ?? 0) - (a.estimate?.monthlyHigh ?? 0) ||
				SEVERITY_RANK[a.severity ?? check.severity] - SEVERITY_RANK[b.severity ?? check.severity] ||
				a.subjectKey.localeCompare(b.subjectKey)
		)
		.slice(0, max);
}

/** When each check last ran cleanly in this environment, from the scan row. */
async function priorRuns(databaseConfigId: string): Promise<Record<string, string>> {
	const row = await prisma.analystCheckScan.findUnique({ where: { databaseConfigId }, select: { summary: true } });
	const raw = row?.summary && typeof row.summary === "object" && !Array.isArray(row.summary) ? (row.summary as Record<string, unknown>).lastRuns : null;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && Number.isFinite(Date.parse(e[1]))));
}

/** A check with a cadence is due when its last clean run is that old, less an hour so the hourly ticks do not drift it. */
export function due(check: Pick<AnyCheck, "cadenceDays">, lastRun: string | undefined, now: Date): boolean {
	if (!check.cadenceDays || !lastRun) return true;
	return now.getTime() - Date.parse(lastRun) >= check.cadenceDays * DAY_MS - 3_600_000;
}

type Fresh = { row: Awaited<ReturnType<typeof reconcileFindings>>["fresh"][number]; kind: CheckKind };

const SEVERITY_ORDER: Record<string, number> = { critical: 0, warning: 1, info: 2 };
const scoreOf = (row: Fresh["row"]) => {
	const story = (row.evidence as { story?: { score?: unknown } } | null)?.story;
	return typeof story?.score === "number" ? story.score : 0;
};

/**
 * The fresh findings worth a model call this scan: the auditor's, cost
 * finder's and policy tuning's most severe three together, drift's three
 * largest, and every fresh story up to the story pass's top N, highest score
 * first. Kinds outside EXPLAINED_KINDS (the classification) get none.
 */
export function chooseExplanations(fresh: Fresh[], storyTopN: number): Fresh[] {
	const bySeverity = (a: Fresh, b: Fresh) => (SEVERITY_ORDER[a.row.severity] ?? 3) - (SEVERITY_ORDER[b.row.severity] ?? 3);
	const explained = fresh.filter((f) => EXPLAINED_KINDS.includes(f.kind));
	const checks = explained.filter((f) => f.kind !== "story" && f.kind !== "drift").sort(bySeverity).slice(0, MAX_EXPLANATIONS_PER_SCAN);
	const stories = explained
		.filter((f) => f.kind === "story")
		.sort((a, b) => scoreOf(b.row) - scoreOf(a.row))
		.slice(0, Math.max(0, storyTopN));
	const drift = explained.filter((f) => f.kind === "drift").sort(bySeverity).slice(0, MAX_EXPLANATIONS_PER_SCAN);
	return [...stories, ...checks, ...drift];
}

/** Claims the environment's scan lease. False when a scan of it is already running. */
async function claim(target: ScanTarget, trigger: "schedule" | "manual", userId: string | null, now: Date): Promise<boolean> {
	await prisma.analystCheckScan.upsert({
		where: { databaseConfigId: target.databaseConfigId },
		create: { databaseConfigId: target.databaseConfigId, organisationId: target.organisationId },
		update: {},
	});
	const { count } = await prisma.analystCheckScan.updateMany({
		where: { databaseConfigId: target.databaseConfigId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		data: {
			lockedUntil: new Date(now.getTime() + SCAN_LEASE_MS),
			lastStartedAt: now,
			lastTrigger: trigger,
			lastRequestedByUserId: userId,
			organisationId: target.organisationId,
		},
	});
	return count > 0;
}

export async function runCheckScan(
	target: ScanTarget,
	options: { kinds?: CheckKind[]; trigger: "schedule" | "manual"; userId?: string | null; now?: Date; checks?: AnyCheck[] }
): Promise<ScanResult> {
	const now = options.now ?? new Date();
	const kinds = options.kinds?.length ? options.kinds : [...CHECK_KINDS];
	if (!(await claim(target, options.trigger, options.userId ?? null, now))) return { ok: false, reason: "busy" };

	const summary: ScanSummary = { checks: 0, failedChecks: [], raised: 0, refreshed: 0, reopened: 0, suppressed: 0, resolved: 0, explained: 0, skipped: [] };
	let crashed = false;
	let lastRuns: Record<string, string> = {};
	try {
		lastRuns = await priorRuns(target.databaseConfigId);
		const settings = await getAnalystSettings(target.organisationId);
		// SHIELD: AI analyst on demand — a scheduled scan uses the model only with automatic runs on; "Scan now" always may.
		const allowModel = options.trigger !== "schedule" || settings.autoRun;
		const ctx: CheckContext = { ...target, now, memo: createMemo(), settings, allowModel };
		const checks = (options.checks ?? checksOf(kinds)).filter((c) => kinds.includes(c.kind));
		const hitsByKind = new Map<CheckKind, StoredHit[]>();
		const cleanByKind = new Map<CheckKind, string[]>();

		for (const check of checks) {
			if (options.trigger === "schedule" && !due(check, lastRuns[check.id], now)) {
				summary.skipped.push(check.id);
				continue;
			}
			summary.checks += 1;
			const window = check.windowOf ? check.windowOf(ctx) : windowFor(check, now);
			try {
				const data = await withTimeout(check.load(ctx, window), CHECK_TIMEOUT_MS);
				const hits = topHits(check, check.evaluate(data, ctx, window));
				const stored = hits.map((hit): StoredHit => {
					// Each finding its own aliases: person-1 is the first person that finding names.
					const p = new Pseudonymiser(settings.pseudonymise);
					const text = hit.render(p);
					return { check, hit, text, subjects: p.subjects(), window };
				});
				hitsByKind.set(check.kind, [...(hitsByKind.get(check.kind) ?? []), ...stored]);
				lastRuns[check.id] = now.toISOString();
				if (check.autoResolve !== false) cleanByKind.set(check.kind, [...(cleanByKind.get(check.kind) ?? []), check.id]);
			} catch (err) {
				summary.failedChecks.push(check.id);
				consoleLog(`AI analyst check ${check.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			}
		}

		const fresh: Fresh[] = [];
		for (const kind of kinds) {
			const outcome = await reconcileFindings({
				organisationId: target.organisationId,
				databaseConfigId: target.databaseConfigId,
				kind,
				ranCleanly: cleanByKind.get(kind) ?? [],
				hits: hitsByKind.get(kind) ?? [],
				now,
			});
			summary.raised += outcome.raised;
			summary.refreshed += outcome.refreshed;
			summary.reopened += outcome.reopened;
			summary.suppressed += outcome.suppressed;
			summary.resolved += outcome.resolved;
			fresh.push(...outcome.fresh.map((row) => ({ row, kind })));
		}

		// Explanations are extra, and only with the analyst on; the service checks the model and the budget.
		if (settings.enabled && allowModel) {
			for (const { row, kind } of chooseExplanations(fresh, settings.storyTopN)) if (await explainFinding(row, kind, now)) summary.explained += 1;
		}
		return { ok: true, summary };
	} catch (err) {
		crashed = true;
		consoleLog(`AI analyst check scan failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return { ok: false, reason: "error" };
	} finally {
		const outcome = crashed || (summary.checks > 0 && summary.failedChecks.length === summary.checks) ? "failed" : summary.failedChecks.length ? "partial" : "ok";
		await prisma.analystCheckScan
			.updateMany({
				where: { databaseConfigId: target.databaseConfigId },
				data: { lockedUntil: null, lastFinishedAt: new Date(), lastOutcome: outcome, summary: { ...summary, kinds, lastRuns } as object },
			})
			.catch(() => undefined);
	}
}
