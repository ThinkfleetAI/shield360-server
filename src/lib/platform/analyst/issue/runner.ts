import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { type Pseudonymiser } from "../privacy";
import { runAnalystTask } from "../service";
import { toolsFromPermissions, ISSUE_TOOLS, type IssueToolName } from "./access";
import type { CloudWatchSource } from "./cloudwatch-logs";
import { cleanIssueAnswer, issueBrief, ISSUE_SYSTEM_PROMPT, ISSUE_WRAP_UP, parseIssueConfidence, type PriorTurn } from "./prompt";
import { issueReader, type ReaderDeps } from "./reader";
import { scopeOf, threadCache } from "./store";
import { IssueLedger, issueTools, type IssueToolContext } from "./tools";
import { ISSUE_LIMITS, ISSUE_SOURCES, type IssueSource, type ProgressLine } from "./types";

// SHIELD: Investigate an issue — runs one turn, the alert investigation
// worker's way: a turn is claimed (pending → running, with a lease, only if
// still pending and unleased, so two workers never run the same one), run
// through the analyst service (its switch, model, plan allowance, daily
// budget and hourly cap, privacy, step cap and timeout, run record and
// metering), and finished as done, skipped (with why) or failed.
//
// The route starts a turn as soon as it is asked (after the response); the
// analyst cron picks up any turn whose run died, and drops pending ones older
// than an hour as expired.
//
// Progress lines are written to the turn as tools start and end, so the page
// can show "checking deploys… found 3 slow traces" while it runs. The
// thread's tool cache is written back at the end.

const LEASE_MS = 3 * 60_000;
const EXPIRE_MS = 60 * 60_000;
const MAX_ATTEMPTS = 2;
export const TURN_TIMEOUT_MS = 120_000;

export type TurnOutcome = "done" | "skipped" | "failed" | "busy";

export type RunDeps = {
	reader?: ReaderDeps;
	tools?: IssueToolContext["deps"];
	cloudWatch?: (projectId: string, environment: string) => Promise<CloudWatchSource[]>;
	contentAllowed?: (databaseConfigId: string) => Promise<boolean>;
	now?: () => Date;
};

async function claim(turnId: string, now: Date): Promise<boolean> {
	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	const { count } = await prisma.issueInvestigationTurn.updateMany({
		where: { id: turnId, OR: [{ status: "pending", ...unleased }, { status: "running", lockedUntil: { lt: now } }], attempts: { lt: MAX_ATTEMPTS } },
		data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 }, startedAt: now },
	});
	return count === 1;
}

async function finish(turnId: string, data: Record<string, unknown>, now: Date) {
	await prisma.issueInvestigationTurn.update({ where: { id: turnId }, data: { ...data, lockedUntil: null, finishedAt: now } });
}

/** Runs one turn to an outcome. Never throws. */
export async function runIssueTurn(turnId: string, deps: RunDeps = {}): Promise<TurnOutcome> {
	const clock = deps.now ?? (() => new Date());
	const now = clock();
	try {
		if (!(await claim(turnId, now))) return "busy";
		const turn = await prisma.issueInvestigationTurn.findUnique({ where: { id: turnId } });
		const thread = turn ? await prisma.issueInvestigation.findUnique({ where: { id: turn.investigationId } }) : null;
		if (!turn || !thread || thread.organisationId !== turn.organisationId) {
			if (turn) await finish(turnId, { status: "failed", reason: "error" }, now);
			return "failed";
		}
		const scope = scopeOf(thread.scope);
		const allowedList = toolsFromPermissions(turn.permissions);
		const allowed = new Set<IssueToolName>(allowedList);

		const env = await prisma.databaseConfig.findUnique({ where: { id: thread.databaseConfigId }, select: { environment: true, projectId: true } });
		if (!env || env.projectId !== thread.projectId) {
			await finish(turnId, { status: "skipped", reason: "no_environment" }, now);
			return "skipped";
		}
		const contentAllowed = await (deps.contentAllowed ?? (async (id: string) => (await import("@/lib/platform/retention/apply")).mayStoreContent(id, "free_text")))(thread.databaseConfigId).catch(() => false);
		const cloudWatch = allowed.has("search_cloudwatch_logs")
			? await (deps.cloudWatch ?? (async (projectId: string, environment: string) => (await import("./cloudwatch-logs")).cloudWatchSources(projectId, environment)))(thread.projectId, env.environment).catch(() => [] as CloudWatchSource[])
			: [];

		const prior: PriorTurn[] = (
			await prisma.issueInvestigationTurn.findMany({
				where: { investigationId: thread.id, status: "done", createdAt: { lt: turn.createdAt } },
				orderBy: { createdAt: "asc" },
				select: { question: true, answer: true },
				take: ISSUE_LIMITS.maxTurns,
			})
		).map((t) => ({ question: t.question, answer: t.answer }));

		// Progress, written in order and never faster than the database takes it.
		const progress: ProgressLine[] = [];
		let writing: Promise<unknown> = Promise.resolve();
		const onProgress = (line: ProgressLine) => {
			// A tool that ends replaces its own running line.
			const open = progress.findIndex((l) => l.tool === line.tool && l.state === "running");
			if (line.state !== "running" && open >= 0) progress.splice(open, 1, line);
			else progress.push(line);
			if (progress.length > ISSUE_LIMITS.maxProgress) progress.splice(0, progress.length - ISSUE_LIMITS.maxProgress);
			const snapshot = [...progress];
			writing = writing.then(() => prisma.issueInvestigationTurn.update({ where: { id: turnId }, data: { progress: snapshot } }).catch(() => undefined));
		};

		const cache = threadCache(thread.cache, () => clock().getTime());
		const reader = issueReader(thread.databaseConfigId, ISSUE_LIMITS.maxReads, deps.reader);
		const ledger = new IssueLedger();
		const unavailable: { source: IssueSource; why: "not_connected" | "denied" }[] = [];
		for (const source of ISSUE_SOURCES) {
			const tools = (Object.keys(ISSUE_TOOLS) as IssueToolName[]).filter((t) => ISSUE_TOOLS[t].source === source);
			if (!tools.some((t) => allowed.has(t))) {
				unavailable.push({ source, why: "denied" });
				ledger.mark(source, "denied");
			}
		}
		if (allowed.has("search_cloudwatch_logs") && !cloudWatch.length) {
			unavailable.push({ source: "cloudwatch_logs", why: "not_connected" });
			ledger.mark("cloudwatch_logs", "not_connected");
		}

		let offered: string[] = [];
		const result = await runAnalystTask({
			organisationId: thread.organisationId,
			databaseConfigId: thread.databaseConfigId,
			feature: "analyst.issue",
			subject: { type: "issue_turn", id: turnId },
			maxSteps: ISSUE_LIMITS.maxSteps,
			maxOutputTokens: 1_600,
			timeoutMs: TURN_TIMEOUT_MS,
			now: clock,
			prepare: async ({ pseudonymiser }: { pseudonymiser: Pseudonymiser }) => {
				const tools = issueTools(
					{
						organisationId: thread.organisationId,
						projectId: thread.projectId,
						databaseConfigId: thread.databaseConfigId,
						turnId,
						scope,
						allowed,
						contentAllowed,
						reader,
						cache,
						cloudWatch,
						now,
						onProgress,
						deps: deps.tools,
					},
					ledger,
					pseudonymiser
				);
				offered = Object.keys(tools);
				return {
					system: ISSUE_SYSTEM_PROMPT,
					brief: issueBrief({
						question: turn.question,
						scope,
						now,
						prior,
						tools: offered,
						unavailable,
						cloudWatchGroups: cloudWatch.flatMap((c) => c.groups.map((g) => g.name)).slice(0, 20),
						p: pseudonymiser,
					}),
					wrapUp: ISSUE_WRAP_UP,
					tools,
					inputSummary: {
						followUp: prior.length > 0,
						apps: scope.apps.length,
						windowHours: Math.round((Date.parse(scope.to) - Date.parse(scope.from)) / 360_000) / 10,
						focus: scope.focus,
						toolsAllowed: allowedList.length,
						cloudWatchConnections: cloudWatch.length,
					},
				};
			},
		});
		await writing;
		if (cache.dirty) await prisma.issueInvestigation.update({ where: { id: thread.id }, data: { cache: cache.serialize() as object } }).catch(() => undefined);

		const sources = ISSUE_SOURCES.filter((s) => ledger.coverage.has(s)).map((source) => ({ source, state: ledger.coverage.get(source)! }));
		const done = clock();
		if (result.status === "refused") {
			await finish(turnId, { status: "skipped", reason: result.reason, progress, sources }, done);
			return "skipped";
		}
		if (result.status === "failed") {
			await finish(turnId, { status: "failed", reason: result.errorCode === "timeout" ? "timeout" : "error", runId: result.runId, progress, sources, evidence: ledger.evidence }, done);
			return "failed";
		}
		const answer = cleanIssueAnswer(result.text, ledger.ids());
		await finish(
			turnId,
			{ status: "done", reason: null, answer, confidence: parseIssueConfidence(answer), evidence: ledger.evidence, sources, progress, runId: result.runId },
			done
		);
		return "done";
	} catch (err) {
		consoleLog(`Issue investigation failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await finish(turnId, { status: "failed", reason: "error" }, clock()).catch(() => undefined);
		return "failed";
	}
}

/** The cron's share: expire stale pending turns, then run any whose run died. */
export async function processIssueTurns({ now = new Date(), limit = 2, deps = {} }: { now?: Date; limit?: number; deps?: RunDeps } = {}) {
	const expired = await prisma.issueInvestigationTurn.updateMany({
		where: { status: "pending", createdAt: { lt: new Date(now.getTime() - EXPIRE_MS) } },
		data: { status: "skipped", reason: "expired", lockedUntil: null, finishedAt: now },
	});
	const dead = await prisma.issueInvestigationTurn.updateMany({
		where: { status: "running", lockedUntil: { lt: now }, attempts: { gte: MAX_ATTEMPTS } },
		data: { status: "failed", reason: "error", lockedUntil: null, finishedAt: now },
	});
	const due = await prisma.issueInvestigationTurn.findMany({
		where: { OR: [{ status: "pending", OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true },
	});
	const summary = { expired: expired.count + dead.count, ran: 0, done: 0 };
	for (const turn of due) {
		const outcome = await runIssueTurn(turn.id, { ...deps, now: () => now });
		if (outcome !== "busy") summary.ran += 1;
		if (outcome === "done") summary.done += 1;
	}
	return summary;
}
