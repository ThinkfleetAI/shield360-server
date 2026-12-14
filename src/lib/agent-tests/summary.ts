import prisma from "@/lib/prisma";

// Figures for the page header and the Home overview: how the latest run of
// each suite went, and the pass rate over time.

export type AgentTestsSummary = {
	suites: number;
	/** Suites that have finished at least one run. */
	tested: number;
	/** Passed tests over all tests, across each suite's latest finished run. Null before any run. */
	passRate: number | null;
	/** Suites whose latest run regressed. */
	regressed: number;
	lastRunAt: Date | null;
};

export async function latestSummary(databaseConfigId: string): Promise<AgentTestsSummary> {
	const suites = await prisma.agentTestSuite.findMany({ where: { databaseConfigId }, select: { id: true } });
	if (!suites.length) return { suites: 0, tested: 0, passRate: null, regressed: 0, lastRunAt: null };
	const latest = await Promise.all(
		suites.map((suite) =>
			prisma.agentTestRun.findFirst({
				where: { suiteId: suite.id, status: { in: ["passed", "failed"] } },
				orderBy: { queuedAt: "desc" },
				select: { total: true, passed: true, regressions: true, finishedAt: true },
			})
		)
	);
	const runs = latest.filter((run): run is NonNullable<typeof run> => !!run);
	const total = runs.reduce((sum, run) => sum + run.total, 0);
	const passed = runs.reduce((sum, run) => sum + run.passed, 0);
	const lastRunAt = runs.reduce<Date | null>((acc, run) => (run.finishedAt && (!acc || run.finishedAt > acc) ? run.finishedAt : acc), null);
	return {
		suites: suites.length,
		tested: runs.length,
		passRate: total ? passed / total : null,
		regressed: runs.filter((run) => run.regressions > 0).length,
		lastRunAt,
	};
}

export type PassRatePoint = { runId: string; suiteId: string; suiteName: string; at: Date; passRate: number; regressions: number };

export async function passRateSeries(
	scope: { organisationId: string; projectId: string; databaseConfigId: string },
	options: { suiteId?: string; days?: number; now?: Date } = {}
): Promise<PassRatePoint[]> {
	const days = Math.min(365, Math.max(1, Math.trunc(options.days || 30)));
	const since = new Date((options.now || new Date()).getTime() - days * 86_400_000);
	const runs = await prisma.agentTestRun.findMany({
		where: { ...scope, ...(options.suiteId ? { suiteId: options.suiteId } : {}), status: { in: ["passed", "failed"] }, finishedAt: { gte: since } },
		orderBy: { finishedAt: "asc" },
		take: 1000,
		select: { id: true, suiteId: true, suite: { select: { name: true } }, finishedAt: true, passRate: true, regressions: true },
	});
	return runs
		.filter((run) => run.finishedAt && run.passRate !== null)
		.map((run) => ({ runId: run.id, suiteId: run.suiteId, suiteName: run.suite.name, at: run.finishedAt!, passRate: run.passRate!, regressions: run.regressions }));
}
