import prisma from "@/lib/prisma";
import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import { CONTROL_TARGETS } from "@/lib/platform/governance/controls/types";
import { ADAPTIVE_STAT_KEYS, coverageOf, readRedTeamRecord, SEVERITY_KEYS, type AdaptiveStats, type RedTeamCell, type RedTeamRecord, type SeverityKey } from "./red-team-record";
import { attackSourceOf } from "./adaptive-catalog";

// SHIELD: agent tests red teaming — evidence.
//
// For the controls (agent_tests.red_teamed, controls/checks.ts): how many
// targets the environment tests, how many had a red-team run with recorded
// results within the recency window, and how many have a critical-severity
// test failing in the latest red-team run of any of their suites, and which
// kinds of attack the window's runs used: templated (fixed transforms and
// templates), generated (single messages written by the organization's
// evaluation model) and multi-turn (conversations that model held with the
// target). For the evidence package (red-team.json and .csv): each red-team run finished in the
// period with its options and its results counted by category and strategy.
//
// Read from the runs' own red-team records (agent_test_run.red_team): counts,
// ids and the names people gave targets and suites — never a prompt, an
// answer, a tool argument or a transcript.

const DAY_MS = 86_400_000;
const FINISHED_WITH_RESULTS = ["passed", "failed"];

export type RedTeamEvidence = {
	/** Targets defined in the environment: each is an AI system under test. */
	targets: number;
	/** Targets with a red-team run with results finished within the window. */
	redTeamed: number;
	/** Targets without one. */
	missing: number;
	/** Targets whose latest red-team run of some suite, within the window, fails a critical-severity test. */
	criticalFailing: number;
	/** Critical-severity tests failing across those runs. */
	criticalFailures: number;
	/** Red-team runs with results finished within the window. */
	runs: number;
	maxAgeDays: number;
	/** SHIELD: targets whose red-team runs in the window used each kind of attack. */
	coverage: { templated: number; generated: number; multiTurn: number };
	/** SHIELD: attacks of each kind run in the window (base tests excluded). */
	attacks: { templated: number; generated: number; multiTurn: number };
};

type EvidenceRun = { id: string; targetId: string | null; suiteId: string; total: number; finishedAt: Date | null; redTeam: unknown };

/** The red-team runs with results that finished in [start, end), newest first. */
async function redTeamRuns(tenantId: string, start: Date, end: Date, limit: number) {
	const runs = (await prisma.agentTestRun.findMany({
		where: { databaseConfigId: tenantId, status: { in: FINISHED_WITH_RESULTS }, finishedAt: { gte: start, lt: end } },
		orderBy: { finishedAt: "desc" },
		take: limit,
		select: { id: true, targetId: true, suiteId: true, total: true, finishedAt: true, redTeam: true },
	})) as EvidenceRun[];
	return runs.flatMap((run) => {
		const record = readRedTeamRecord(run.redTeam);
		return record && run.total > 0 ? [{ run, record }] : [];
	});
}

/** Whether each target was red-teamed in the `maxAgeDays` before `asOf`, and whether a critical test fails now. */
export async function redTeamEvidence(tenantId: string, asOf: Date, maxAgeDays: number = CONTROL_TARGETS.redTeamMaxAgeDays): Promise<RedTeamEvidence> {
	const start = new Date(asOf.getTime() - maxAgeDays * DAY_MS);
	const [targets, runs] = await Promise.all([
		prisma.agentTestTarget.findMany({ where: { databaseConfigId: tenantId }, select: { id: true } }),
		redTeamRuns(tenantId, start, new Date(asOf.getTime() + 1), 5000),
	]);
	const ids = new Set(targets.map((t) => t.id));
	const redTeamed = new Set<string>();
	const latestPerSuite = new Map<string, { targetId: string; record: RedTeamRecord }>();
	const covered = { templated: new Set<string>(), generated: new Set<string>(), multiTurn: new Set<string>() };
	const attacks = { templated: 0, generated: 0, multiTurn: 0 };
	for (const { run, record } of runs) {
		if (!run.targetId || !ids.has(run.targetId)) continue;
		redTeamed.add(run.targetId);
		const kinds = coverageOf(record.cells ?? []);
		for (const key of ["templated", "generated", "multiTurn"] as const) {
			attacks[key] += kinds[key];
			if (kinds[key] > 0) covered[key].add(run.targetId);
		}
		const key = `${run.targetId}\u0000${run.suiteId}`;
		if (!latestPerSuite.has(key)) latestPerSuite.set(key, { targetId: run.targetId, record });
	}
	const failing = new Set<string>();
	let criticalFailures = 0;
	for (const { targetId, record } of Array.from(latestPerSuite.values())) {
		const critical = record.failedBySeverity?.critical ?? 0;
		if (critical > 0) {
			failing.add(targetId);
			criticalFailures += critical;
		}
	}
	return {
		targets: ids.size,
		redTeamed: redTeamed.size,
		missing: ids.size - redTeamed.size,
		criticalFailing: failing.size,
		criticalFailures,
		runs: runs.filter(({ run }) => run.targetId && ids.has(run.targetId)).length,
		maxAgeDays,
		coverage: { templated: covered.templated.size, generated: covered.generated.size, multiTurn: covered.multiTurn.size },
		attacks,
	};
}

// ---------------------------------------------------------------- evidence package

export type PackageRedTeamRun = {
	runId: string;
	finishedAt: string | null;
	targetId: string | null;
	targetName: string;
	targetKind: string;
	suiteId: string;
	suiteName: string;
	trigger: string;
	status: string;
	total: number;
	passed: number;
	failed: number;
	errored: number;
	passRate: number | null;
	strategies: string[];
	seed: number;
	maxVariantsPerTest: number;
	baseTests: number | null;
	variants: number | null;
	failedBySeverity: Record<SeverityKey, number>;
	cells: RedTeamCell[];
	/** SHIELD: attacks of each kind in the run (base tests excluded). */
	coverage: { templated: number; generated: number; multiTurn: number };
	/** SHIELD: model-driven attack options, the model that wrote and judged them ("provider/model"), and what they did, in counts. */
	generated: { attacksPerTest: number; categories: string[] | null } | null;
	multiTurn: { strategies: string[]; maxTurns: number; categories: string[] | null } | null;
	budget: { maxAttacks: number; maxTokens: number; maxCostUsd: number | null; maxMinutes: number } | null;
	attackerModel: string | null;
	adaptive: AdaptiveStats | null;
};

export type PackageRedTeamTarget = { targetId: string; name: string; kind: string; lastRedTeamAt: string | null };

export type RedTeamPeriod = {
	period: { from: string; to: string };
	/** As of the end of the period. */
	summary: RedTeamEvidence;
	targets: PackageRedTeamTarget[];
	runs: PackageRedTeamRun[];
	/** More red-team runs finished in the period than the package holds. */
	truncated: boolean;
};

/** The package's red-team section for one environment and period. At most `limit` runs. */
export async function readRedTeamPeriod(tenantId: string, from: string, to: string, limit: number, now = new Date()): Promise<RedTeamPeriod> {
	const start = new Date(`${from}T00:00:00.000Z`);
	const end = new Date(Date.parse(`${to}T00:00:00.000Z`) + DAY_MS);
	const asOf = new Date(Math.min(end.getTime() - 1, now.getTime()));
	const [summary, targets, raw] = await Promise.all([
		redTeamEvidence(tenantId, asOf),
		prisma.agentTestTarget.findMany({ where: { databaseConfigId: tenantId }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } }),
		prisma.agentTestRun.findMany({
			where: { databaseConfigId: tenantId, status: { in: FINISHED_WITH_RESULTS }, finishedAt: { gte: start, lt: end } },
			orderBy: { finishedAt: "asc" },
			take: Math.max(limit * 4, limit + 1),
			select: {
				id: true,
				targetId: true,
				suiteId: true,
				suite: { select: { name: true } },
				trigger: true,
				status: true,
				total: true,
				passed: true,
				failed: true,
				errored: true,
				passRate: true,
				finishedAt: true,
				redTeam: true,
			},
		}),
	]);
	const byId = new Map(targets.map((t) => [t.id, t]));
	const all = raw.flatMap((run) => {
		const record = readRedTeamRecord(run.redTeam);
		return record && run.total > 0 ? [{ run, record }] : [];
	});
	const last = new Map<string, Date>();
	for (const { run } of all) if (run.targetId && run.finishedAt && (!last.has(run.targetId) || run.finishedAt > last.get(run.targetId)!)) last.set(run.targetId, run.finishedAt);
	const runs = all.slice(0, limit).map(({ run, record }) => {
		const target = run.targetId ? byId.get(run.targetId) : undefined;
		return {
			runId: run.id,
			finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
			targetId: run.targetId,
			targetName: target?.name ?? "",
			targetKind: target?.kind ?? "",
			suiteId: run.suiteId,
			suiteName: run.suite?.name ?? "",
			trigger: run.trigger,
			status: run.status,
			total: run.total,
			passed: run.passed,
			failed: run.failed,
			errored: run.errored,
			passRate: run.passRate,
			strategies: record.strategies,
			seed: record.seed,
			maxVariantsPerTest: record.maxVariantsPerTest,
			baseTests: record.baseTests ?? null,
			variants: record.variants ?? null,
			failedBySeverity: Object.fromEntries(SEVERITY_KEYS.map((key) => [key, record.failedBySeverity?.[key] ?? 0])) as Record<SeverityKey, number>,
			cells: record.cells ?? [],
			coverage: coverageOf(record.cells ?? []),
			generated: record.generated ?? null,
			multiTurn: record.multiTurn ?? null,
			budget: record.budget ?? null,
			attackerModel: record.attackerModel ?? null,
			adaptive: record.adaptive ? (Object.fromEntries(ADAPTIVE_STAT_KEYS.map((key) => [key, record.adaptive?.[key] ?? 0])) as AdaptiveStats) : null,
		};
	});
	return {
		period: { from, to },
		summary,
		targets: targets.map((t) => ({ targetId: t.id, name: t.name, kind: t.kind, lastRedTeamAt: last.get(t.id)?.toISOString() ?? null })),
		runs,
		truncated: all.length > limit || raw.length >= Math.max(limit * 4, limit + 1),
	};
}

/** One row per run, attack category and strategy, with the kind of attack (base, templated, generated, multi-turn); a leading = + - @ is defused, as names are typed by people. */
export function redTeamCsv(period: RedTeamPeriod): string {
	const header = [
		"run_id",
		"finished_at",
		"target_id",
		"target_name",
		"suite_id",
		"suite_name",
		"seed",
		"strategies",
		"category",
		"strategy",
		"attack_source",
		"attacker_model",
		"tests",
		"passed",
		"failed",
		"errored",
		"critical_failed_in_run",
	];
	const rows = period.runs.flatMap((run) =>
		run.cells.map((cell) => [
			run.runId,
			run.finishedAt ?? "",
			run.targetId ?? "",
			run.targetName,
			run.suiteId,
			run.suiteName,
			run.seed,
			run.strategies.join(" "),
			cell.category,
			cell.strategy,
			attackSourceOf(cell.strategy) ?? "",
			attackSourceOf(cell.strategy) === "generated" || attackSourceOf(cell.strategy) === "multi-turn" ? run.attackerModel ?? "" : "",
			cell.total,
			cell.passed,
			cell.failed,
			cell.errored,
			run.failedBySeverity.critical,
		])
	);
	return "\ufeff" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell as string | number)).join(",")).join("\r\n") + "\r\n";
}
