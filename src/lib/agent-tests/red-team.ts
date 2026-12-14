import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { CONTROL_TARGETS } from "@/lib/platform/governance/controls/types";
import { checkRedTeam, Issues, parseSuiteYaml } from "./config";
import {
	ADAPTIVE_STAT_KEYS,
	mergeCells,
	readRedTeamRecord,
	rollUp,
	SEVERITY_KEYS,
	type AdaptiveStats,
	type RedTeamCell,
	type RedTeamRecord,
	type RollUpRow,
	type SeverityKey,
} from "./red-team-record";
import { enqueueRun, type RunDeps } from "./runs";
import { scopeOf, type AgentTestsContext } from "./scope";
import { expandedCount, isAdaptive, type RedTeamOptions } from "./strategies";
import { describeAttacker } from "./attacker";
import { supportsConversation, type HttpTargetSettings } from "./http-target";
import { RED_TEAM_LIMITS } from "./strategy-catalog";
import { AgentTestsInputError, findTarget } from "./targets";

// Red-team passes: a target's suites, run with attack strategies, and what
// the latest pass of each suite found, by attack category and strategy.
//
// A pass queues one run of each of the target's suites (or the ones named),
// with the strategies recorded on the run; the worker makes the variants
// (strategies.ts) when it runs. Nothing about a pass is stored apart from its
// runs, so a pass is as scoped as they are: the caller's organisation, project
// and environment, never another's.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SUITES = 50;

/** Invalid options, with every issue found. */
export class RedTeamOptionsError extends AgentTestsInputError {
	constructor(readonly issues: string[]) {
		super(getMessage().AGENT_TESTS_RED_TEAM_INVALID);
		this.name = "RedTeamOptionsError";
	}
}

export type RedTeamRequest = { targetId: string; suiteIds: string[] | null; options: RedTeamOptions };

/** A pass request as the route receives it: the target, optionally some of its suites, and the strategy options. */
export function readRedTeamRequest(body: Record<string, unknown>): RedTeamRequest {
	const m = getMessage();
	if (typeof body.targetId !== "string" || !ID.test(body.targetId)) throw new AgentTestsInputError(m.AGENT_TESTS_RED_TEAM_TARGET_REQUIRED);
	let suiteIds: string[] | null = null;
	if (body.suiteIds !== undefined && body.suiteIds !== null) {
		if (!Array.isArray(body.suiteIds) || body.suiteIds.length > MAX_SUITES || body.suiteIds.some((id) => typeof id !== "string" || !ID.test(id))) {
			throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_BAD_FIELD("suiteIds"));
		}
		suiteIds = Array.from(new Set(body.suiteIds as string[]));
	}
	const issues = new Issues();
	const options = checkRedTeam(
		{
			strategies: body.strategies,
			...(body.seed !== undefined && body.seed !== null ? { seed: body.seed } : {}),
			...(body.maxVariantsPerTest !== undefined && body.maxVariantsPerTest !== null ? { maxVariantsPerTest: body.maxVariantsPerTest } : {}),
			...(body.injectVar !== undefined && body.injectVar !== null && body.injectVar !== "" ? { injectVar: body.injectVar } : {}),
			// SHIELD: model-driven attacks, written and judged by the organization's evaluation model.
			...(body.generated !== undefined && body.generated !== null ? { generated: body.generated } : {}),
			...(body.multiTurn !== undefined && body.multiTurn !== null ? { multiTurn: body.multiTurn } : {}),
			...(body.budget !== undefined && body.budget !== null ? { budget: body.budget } : {}),
		},
		"options",
		issues
	);
	if (!options) throw new RedTeamOptionsError(issues.list);
	return { targetId: body.targetId, suiteIds, options };
}

/** Queues a red-team run of each of the target's suites. Refuses the whole pass if any suite would grow past the limit. */
export async function startRedTeamPass(context: AgentTestsContext, request: RedTeamRequest, deps: RunDeps = {}) {
	const m = getMessage();
	const target = await findTarget(context, request.targetId);
	if (!target) throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_NOT_FOUND, 404);
	let suites = await prisma.agentTestSuite.findMany({ where: { ...scopeOf(context), targetId: target.id }, orderBy: { name: "asc" } });
	if (request.suiteIds) {
		const wanted = new Set(request.suiteIds);
		suites = suites.filter((suite) => wanted.has(suite.id));
		if (suites.length !== wanted.size) throw new AgentTestsInputError(m.AGENT_TESTS_NOT_FOUND, 404);
	}
	if (!suites.length) throw new AgentTestsInputError(m.AGENT_TESTS_RED_TEAM_NO_SUITES, 409);
	if (isAdaptive(request.options)) {
		// Model-driven attacks are written and judged by the organization's own evaluation model, and by nothing else.
		const attacker = await (deps.describeAttacker || describeAttacker)(context.databaseConfigId);
		if (!attacker.configured) throw new AgentTestsInputError(m.AGENT_TESTS_RED_TEAM_NO_ATTACKER_MODEL, 409);
		// A conversation needs an endpoint that takes one: the history in its body, or a conversation id it keeps state by.
		if (request.options.multiTurn && target.kind === "http" && !supportsConversation(target.settings as unknown as HttpTargetSettings)) {
			throw new AgentTestsInputError(m.AGENT_TESTS_RED_TEAM_NO_CONVERSATION, 409);
		}
	}
	const issues: string[] = [];
	for (const suite of suites) {
		const validation = parseSuiteYaml(suite.config);
		if (!validation.ok) {
			issues.push(m.AGENT_TESTS_RED_TEAM_SUITE_INVALID(suite.name));
			continue;
		}
		const tests = expandedCount(validation.config, request.options);
		if (tests > RED_TEAM_LIMITS.expandedTests) issues.push(m.AGENT_TESTS_RED_TEAM_SUITE_TOO_LARGE(suite.name, tests, RED_TEAM_LIMITS.expandedTests));
	}
	if (issues.length) throw new RedTeamOptionsError(issues);
	const redTeam: RedTeamRecord = { ...request.options };
	const runs: { id: string; suiteId: string; created: boolean }[] = [];
	for (const suite of suites) {
		const { run, created } = await enqueueRun({ suite, trigger: "manual", requestedBy: context.userId, redTeam }, deps);
		runs.push({ id: run.id, suiteId: suite.id, created });
	}
	return { targetId: target.id, options: request.options, runs };
}

// ---------------------------------------------------------------- the report

export type RedTeamRunSummary = {
	runId: string;
	suiteId: string;
	suiteName: string;
	status: string;
	trigger: string;
	finishedAt: string | null;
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
	/** SHIELD: model-driven attacks, when the run used them. */
	generated: { attacksPerTest: number } | null;
	multiTurn: { strategies: string[]; maxTurns: number } | null;
	attackerModel: string | null;
	adaptive: AdaptiveStats | null;
};

export type RedTeamTargetReport = {
	id: string;
	name: string;
	kind: string;
	lastRedTeamAt: string | null;
	/** Red-teamed within the recency window the control check uses. */
	current: boolean;
	/** The latest red-team run of each suite. */
	runs: RedTeamRunSummary[];
	cells: RedTeamCell[];
	byCategory: RollUpRow[];
	byStrategy: RollUpRow[];
	/** SHIELD: by kind of attack — base tests, templated, generated, multi-turn. */
	bySource: RollUpRow[];
	failedBySeverity: Record<SeverityKey, number>;
	/** Red-team runs queued or running now. */
	active: number;
};

export type RedTeamReport = {
	recencyDays: number;
	/** SHIELD: the evaluation model that writes and judges model-driven attacks, if one is configured. */
	attacker: { configured: boolean; model: string | null };
	targets: RedTeamTargetReport[];
};

const zeroSeverities = () => Object.fromEntries(SEVERITY_KEYS.map((key) => [key, 0])) as Record<SeverityKey, number>;

export function addSeverities(into: Record<SeverityKey, number>, from: Partial<Record<SeverityKey, number>> | undefined) {
	for (const key of SEVERITY_KEYS) into[key] += from?.[key] ?? 0;
	return into;
}

type ReportRun = {
	id: string;
	suiteId: string;
	suite: { name: string } | null;
	targetId: string | null;
	trigger: string;
	status: string;
	total: number;
	passed: number;
	failed: number;
	errored: number;
	passRate: number | null;
	finishedAt: Date | null;
	redTeam: unknown;
};

export function runSummary(run: ReportRun, record: RedTeamRecord): RedTeamRunSummary {
	return {
		runId: run.id,
		suiteId: run.suiteId,
		suiteName: run.suite?.name ?? "",
		status: run.status,
		trigger: run.trigger,
		finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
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
		failedBySeverity: addSeverities(zeroSeverities(), record.failedBySeverity),
		generated: record.generated ? { attacksPerTest: record.generated.attacksPerTest } : null,
		multiTurn: record.multiTurn ? { strategies: record.multiTurn.strategies, maxTurns: record.multiTurn.maxTurns } : null,
		attackerModel: record.attackerModel ?? null,
		adaptive: record.adaptive ? (Object.fromEntries(ADAPTIVE_STAT_KEYS.map((key) => [key, record.adaptive?.[key] ?? 0])) as AdaptiveStats) : null,
	};
}

/** Each target's latest red-team run per suite, and their results by category and strategy. */
export async function redTeamReport(
	context: AgentTestsContext,
	options: { targetId?: string; now?: Date; describeAttacker?: RunDeps["describeAttacker"] } = {}
): Promise<RedTeamReport> {
	const scope = scopeOf(context);
	const now = options.now ?? new Date();
	const recencyDays = CONTROL_TARGETS.redTeamMaxAgeDays;
	const attackerPromise = (options.describeAttacker || describeAttacker)(context.databaseConfigId).catch(() => ({ configured: false, model: null }));
	if (options.targetId && !ID.test(options.targetId)) return { recencyDays, attacker: await attackerPromise, targets: [] };
	const byTarget = options.targetId ? { targetId: options.targetId } : {};
	const [targets, finished, active, attacker] = await Promise.all([
		prisma.agentTestTarget.findMany({ where: { ...scope, ...(options.targetId ? { id: options.targetId } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } }),
		prisma.agentTestRun.findMany({
			where: { ...scope, ...byTarget, status: { in: ["passed", "failed"] } },
			orderBy: { queuedAt: "desc" },
			take: 1000,
			select: {
				id: true,
				suiteId: true,
				suite: { select: { name: true } },
				targetId: true,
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
		prisma.agentTestRun.findMany({ where: { ...scope, ...byTarget, status: { in: ["queued", "running"] } }, select: { targetId: true, redTeam: true } }),
		attackerPromise,
	]);
	const since = now.getTime() - recencyDays * 86_400_000;
	return {
		recencyDays,
		attacker,
		targets: targets.map((target) => {
			const latest = new Map<string, { run: ReportRun; record: RedTeamRecord }>();
			for (const run of finished as ReportRun[]) {
				if (run.targetId !== target.id || latest.has(run.suiteId)) continue;
				const record = readRedTeamRecord(run.redTeam);
				if (record && run.total > 0) latest.set(run.suiteId, { run, record });
			}
			const picked = Array.from(latest.values());
			const cells = mergeCells(picked.map((p) => p.record.cells ?? []));
			const lastRedTeamAt = picked.reduce<Date | null>((acc, p) => (p.run.finishedAt && (!acc || p.run.finishedAt > acc) ? p.run.finishedAt : acc), null);
			return {
				id: target.id,
				name: target.name,
				kind: target.kind,
				lastRedTeamAt: lastRedTeamAt ? lastRedTeamAt.toISOString() : null,
				current: !!lastRedTeamAt && lastRedTeamAt.getTime() >= since,
				runs: picked.map((p) => runSummary(p.run, p.record)).sort((a, b) => a.suiteName.localeCompare(b.suiteName)),
				cells,
				byCategory: rollUp(cells, "category"),
				byStrategy: rollUp(cells, "strategy"),
				bySource: rollUp(cells, "source"),
				failedBySeverity: picked.reduce((acc, p) => addSeverities(acc, p.record.failedBySeverity), zeroSeverities()),
				active: active.filter((run) => run.targetId === target.id && readRedTeamRecord(run.redTeam)).length,
			};
		}),
	};
}
