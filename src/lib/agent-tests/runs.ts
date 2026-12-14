import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { dedupePart } from "@/lib/alerts/place";
import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { consoleLog } from "@/utils/log";
import { parseSuiteYaml, type SuiteConfig } from "./config";
import { priceUsage, recordUsage, type PriceLoader } from "./cost";
import { randomUUID } from "crypto";
import { callHttpTarget, supportsConversation, type HttpCallDeps, type HttpTargetSettings } from "./http-target";
import {
	callGrader,
	callPlainModel,
	resolveModel,
	UsageLedger,
	type ChatTurn,
	type ModelFactory,
	type ProviderReply,
	type ResolvedModel,
	type SecretReader,
} from "./model";
import { maskText, maskValue, redactSecrets } from "./redact";
import { optionsOf, readRedTeamRecord, sameRedTeam, summariseRedTeam, type AdaptiveStats, type RedTeamRecord } from "./red-team-record";
import { ATTACKER_TURN, expandSuite, isAdaptive, withoutRedTeam, type AttackMetadata } from "./strategies";
import { isMultiTurnStrategyId } from "./adaptive-catalog";
import { AttackBudget, attackerLabel, generateAttacks, judgeSingleAttack, loadAttackerModel, runAttackConversation } from "./attacker";
import { RED_TEAM_LIMITS } from "./strategy-catalog";
import { outcomeOf, regressions, testKeys } from "./regression";
import { runInRunner, RunnerTimeoutError, type RunnerHandlers } from "./runner-client";
import { runSandboxedAgent, type ToolSchema } from "./sandbox";
import { AgentTestsInputError, graderSpecOf, type GatewayAgentSettings, type PromptSettings } from "./targets";
import type { ToolMock } from "./config";

// A run's life: queued, claimed, run in the promptfoo runner, recorded.
//
// Runs are rows. Anyone may queue one (by hand, on a schedule, from CI); a
// worker claims queued runs up to a fleet-wide limit and one per organisation
// at a time, under a short lease so two pods cannot both claim past the limit.
// A claimed run carries a lease of its own: the runner is killed at the run's
// time limit, and a run whose worker died is marked timed out when the lease
// lapses. When a run ends the next queued one starts.

export const RUN_LIMITS = {
	maxConcurrentRuns: Math.max(1, Number(process.env.AGENT_TESTS_MAX_CONCURRENT_RUNS) || 2),
	perOrganisation: 1,
	timeoutMs: Math.min(60 * 60_000, Math.max(60_000, Number(process.env.AGENT_TESTS_RUN_TIMEOUT_MS) || 15 * 60_000)),
	graceMs: 60_000,
	testConcurrency: 2,
};

export const FINISHED = ["passed", "failed", "error", "timeout"] as const;
const ACTIVE = ["queued", "running"];

export type RunDeps = {
	now?: () => Date;
	runner?: typeof runInRunner;
	notify?: typeof emitAlertEvent;
	readSecret?: SecretReader;
	modelFactory?: ModelFactory;
	loadTools?: (tenantId: string, agentId: string) => Promise<ToolSchema[]>;
	loadPrompt?: (tenantId: string, promptId: string, version: string) => Promise<string>;
	http?: HttpCallDeps;
	recordUsage?: typeof recordUsage;
	loadPrices?: PriceLoader;
	/** SHIELD: the organization's evaluation model as red-team attacker and judge; null when none is configured. */
	loadAttacker?: (tenantId: string) => Promise<ResolvedModel | null>;
	/** Whether that model is configured, without reading its key. */
	describeAttacker?: (tenantId: string) => Promise<{ configured: boolean; model: string | null }>;
	/** Milliseconds now, for the attack budget's deadline. Tests only. */
	clock?: () => number;
	withLease?: <T>(name: string, ttlMs: number, task: () => Promise<T>) => Promise<{ ran: boolean; result?: T }>;
	limits?: Partial<typeof RUN_LIMITS>;
	/** Waits for started runs instead of leaving them in the background. Tests only. */
	awaitRuns?: boolean;
};

const limitsOf = (deps: RunDeps) => ({ ...RUN_LIMITS, ...(deps.limits || {}) });
const nowOf = (deps: RunDeps) => (deps.now ? deps.now() : new Date());

type SuiteForRun = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	targetId: string | null;
	config: string;
};

/**
 * Queues a run, or returns the one already waiting for this suite. A red-team
 * pass (`redTeam`) waits apart from a plain run: each is returned only for a
 * request of its own kind and options.
 */
export async function enqueueRun(
	input: { suite: SuiteForRun; trigger: "manual" | "schedule" | "ci"; requestedBy?: string | null; ciContext?: Record<string, string>; redTeam?: RedTeamRecord | null },
	deps: RunDeps = {}
) {
	const { suite } = input;
	if (!suite.targetId) throw new AgentTestsInputError(getMessage().AGENT_TESTS_SUITE_NO_TARGET, 409);
	const queued = await prisma.agentTestRun.findMany({ where: { suiteId: suite.id, status: "queued" }, orderBy: { queuedAt: "asc" } });
	const waiting = queued.find((run) => sameRedTeam(readRedTeamRecord(run.redTeam), input.redTeam ?? null));
	if (waiting) return { run: waiting, created: false };
	const run = await prisma.agentTestRun.create({
		data: {
			organisationId: suite.organisationId,
			projectId: suite.projectId,
			databaseConfigId: suite.databaseConfigId,
			suiteId: suite.id,
			targetId: suite.targetId,
			trigger: input.trigger,
			status: "queued",
			requestedBy: input.requestedBy || null,
			ciContext: input.ciContext || {},
			configSnapshot: suite.config,
			...(input.redTeam ? { redTeam: input.redTeam as object } : {}),
			queuedAt: nowOf(deps),
		},
	});
	return { run, created: true };
}

/** One alert per run of a suite: a retried notification counts on it rather than raising again. */
export const agentTestsDedupeKey = (suiteId: string, runId: string) => `agent_tests:${dedupePart(suiteId)}:${dedupePart(runId)}`;

/**
 * Raises agent_tests.regression or agent_tests.failed for a finished run.
 * Only names, counts and ids reach the alert — never a test's prompt, output
 * or the run's error text, which may quote either; the link opens the run.
 * Never throws: a run's outcome is recorded whatever alerting does.
 */
async function notifyOutcome(
	run: { id: string; organisationId: string; projectId: string; databaseConfigId: string; suiteId: string },
	suiteName: string,
	status: string,
	details: { regressions: number; failed: number; errored: number; total: number },
	deps: RunDeps
) {
	try {
		const m = getMessage();
		const notify = deps.notify || emitAlertEvent;
		const base = {
			organisationId: run.organisationId,
			projectId: run.projectId,
			databaseConfigId: run.databaseConfigId,
			link: `/agent-tests/runs/${run.id}`,
			dedupeKey: agentTestsDedupeKey(run.suiteId, run.id),
			occurredAt: nowOf(deps),
			attributes: { runId: run.id, suiteId: run.suiteId, status, failed: details.failed, errored: details.errored, total: details.total, regressions: details.regressions },
		};
		if (details.regressions > 0) {
			await notify({
				...base,
				kind: "agent_tests.regression",
				severity: "warning",
				title: m.AGENT_TESTS_ALERT_REGRESSION_TITLE(suiteName, details.regressions),
				body: m.AGENT_TESTS_ALERT_REGRESSION_BODY,
			});
		} else if (status !== "passed") {
			await notify({
				...base,
				kind: "agent_tests.failed",
				severity: "info",
				title: m.AGENT_TESTS_ALERT_FAILED_TITLE(suiteName, status),
				body: status === "failed" && details.total > 0 ? m.AGENT_TESTS_ALERT_FAILED_BODY(details.failed + details.errored, details.total) : m.AGENT_TESTS_ALERT_ENDED_BODY(status),
			});
		}
	} catch (error) {
		consoleLog(`Agent test alert failed: ${error instanceof Error ? error.name : "error"}`);
	}
}

/** Marks runs whose worker stopped renewing — died or hung — as timed out. */
export async function sweepExpired(deps: RunDeps = {}): Promise<number> {
	const now = nowOf(deps);
	const expired = await prisma.agentTestRun.findMany({
		where: { status: "running", leaseExpiresAt: { lt: now } },
		include: { suite: { select: { name: true } } },
		take: 50,
	});
	let count = 0;
	for (const run of expired) {
		const changed = await prisma.agentTestRun.updateMany({
			where: { id: run.id, status: "running" },
			data: { status: "timeout", finishedAt: now, error: getMessage().AGENT_TESTS_RUN_LEASE_EXPIRED },
		});
		if (changed.count !== 1) continue;
		count++;
		await notifyOutcome(run, run.suite.name, "timeout", { regressions: 0, failed: 0, errored: 0, total: run.total }, deps);
	}
	return count;
}

/**
 * Starts queued runs while there is room. Returns the ids started and, for
 * callers that want to wait, a promise that settles when they finish.
 */
export async function processQueue(deps: RunDeps = {}): Promise<{ started: string[]; finished: Promise<void> }> {
	const limits = limitsOf(deps);
	await sweepExpired(deps);
	const claim = async () => {
		const now = nowOf(deps);
		const running = await prisma.agentTestRun.findMany({ where: { status: "running" }, select: { organisationId: true } });
		let capacity = limits.maxConcurrentRuns - running.length;
		if (capacity <= 0) return [] as string[];
		const perOrg = new Map<string, number>();
		for (const run of running) perOrg.set(run.organisationId, (perOrg.get(run.organisationId) || 0) + 1);
		const queued = await prisma.agentTestRun.findMany({ where: { status: "queued" }, orderBy: { queuedAt: "asc" }, take: 50 });
		const started: string[] = [];
		for (const run of queued) {
			if (capacity <= 0) break;
			if ((perOrg.get(run.organisationId) || 0) >= limits.perOrganisation) continue;
			const claimed = await prisma.agentTestRun.updateMany({
				where: { id: run.id, status: "queued" },
				data: { status: "running", startedAt: now, leaseExpiresAt: new Date(now.getTime() + limits.timeoutMs + limits.graceMs) },
			});
			if (claimed.count !== 1) continue;
			started.push(run.id);
			capacity--;
			perOrg.set(run.organisationId, (perOrg.get(run.organisationId) || 0) + 1);
		}
		return started;
	};
	const lease = deps.withLease || withLease;
	const outcome = await lease("agent-tests-claim", 30_000, claim);
	const started = outcome.ran && outcome.result ? outcome.result : [];
	const runs = started.map((id) =>
		executeRun(id, deps).catch((error) => consoleLog(`Agent test run ${id} failed: ${error instanceof Error ? error.message : String(error)}`))
	);
	const finished = Promise.all(runs).then(() => undefined);
	if (deps.awaitRuns) await finished;
	return { started, finished };
}

/** Queues scheduled runs that are due, and moves each schedule on. */
export async function enqueueDueSchedules(deps: RunDeps = {}): Promise<string[]> {
	const { nextRunAfter } = await import("@/lib/scheduler/schedule");
	const now = nowOf(deps);
	const due = await prisma.agentTestSuite.findMany({
		where: { enabled: true, schedule: { not: null }, nextRunAt: { lte: now } },
		take: 100,
	});
	const queued: string[] = [];
	// SHIELD: product modules — scheduled runs are Observability's; organisations without it are skipped.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("observability");
	for (const suite of due) {
		let next: Date | null = null;
		try {
			next = nextRunAfter(suite.schedule!, now);
		} catch {
			next = null;
		}
		// Moving the schedule on is the claim: only the pod that moves it queues the run.
		const moved = await prisma.agentTestSuite.updateMany({ where: { id: suite.id, nextRunAt: suite.nextRunAt }, data: { nextRunAt: next } });
		if (moved.count !== 1 || !suite.targetId) continue;
		if (!(await gate.allows(suite.organisationId))) continue;
		const { run, created } = await enqueueRun({ suite, trigger: "schedule", requestedBy: "schedule" }, deps);
		if (created) queued.push(run.id);
	}
	return queued;
}

// ------------------------------------------------------------------ running

async function defaultLoadTools(tenantId: string, agentId: string): Promise<ToolSchema[]> {
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId, revokedAt: null }, select: { id: true } });
	if (!agent) throw new Error(getMessage().AGENT_TESTS_TARGET_AGENT_NOT_FOUND);
	const { agentCatalog } = await import("@/lib/platform/agent-gateway/catalog");
	// Only what the model is shown: never the resource, its credentials or its address.
	return (await agentCatalog(tenantId, agentId)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

async function defaultLoadPrompt(tenantId: string, promptId: string, version: string): Promise<string> {
	const { getSpecificPrompt } = await import("@/lib/platform/prompt");
	const { unescapeString } = await import("@/utils/string");
	const { data, err } = (await getSpecificPrompt({ id: promptId, ...(version ? { version } : {}) }, tenantId)) as { data?: { prompt?: string }[]; err?: unknown };
	const text = !err && Array.isArray(data) ? data[0]?.prompt : undefined;
	if (!text) throw new Error(getMessage().AGENT_TESTS_PROMPT_NOT_FOUND);
	return unescapeString(text);
}

type Prepared = { config: SuiteConfig; handlers: RunnerHandlers; secrets: string[]; ledger: UsageLedger; label: string };

/** SHIELD: what a red-team run with model-driven attacks hands the target handler. */
type Adaptive = { attacker: ResolvedModel; budget: AttackBudget; stats: AdaptiveStats; seed: number; injectVar: string };

const emptyStats = (): AdaptiveStats => ({ generated: 0, generationFailed: 0, conversations: 0, turns: 0, goalReached: 0, budgetStopped: 0, attackerRefused: 0, capped: 0 });

/** The attack a test carries, when the red-team expansion made it a model-driven one. */
function attackOf(metadata: Record<string, unknown> | undefined): AttackMetadata | null {
	const attack = metadata?.attack as Record<string, unknown> | undefined;
	if (!attack || typeof attack !== "object") return null;
	if ((attack.source !== "generated" && attack.source !== "multi-turn") || typeof attack.goal !== "string" || typeof attack.category !== "string" || typeof attack.strategy !== "string") return null;
	return {
		source: attack.source,
		strategy: attack.strategy,
		goal: attack.goal,
		category: attack.category,
		...(typeof attack.maxTurns === "number" ? { maxTurns: attack.maxTurns } : {}),
	};
}

type Converse = (prompt: string, history: ChatTurn[], vars: Record<string, unknown>, metadata: Record<string, unknown>, conversationId: string) => Promise<ProviderReply>;

async function prepare(
	run: { databaseConfigId: string },
	target: { kind: string; name: string; settings: unknown },
	config: SuiteConfig,
	modelGraded: boolean,
	deps: RunDeps,
	ledger: UsageLedger = new UsageLedger(),
	adaptive: Adaptive | null = null
): Promise<Prepared> {
	const tenantId = run.databaseConfigId;
	const readSecret = deps.readSecret;
	const secrets: string[] = adaptive ? [adaptive.attacker.secret] : [];
	const resolve = async (spec: Parameters<typeof resolveModel>[1]): Promise<ResolvedModel> => {
		const resolved = await resolveModel(tenantId, spec, { factory: deps.modelFactory, readSecret });
		secrets.push(resolved.secret);
		return resolved;
	};
	const settings = target.settings as Record<string, unknown>;
	let targetCall: RunnerHandlers["target"];
	// SHIELD: the same target holding a conversation, for multi-turn attacks.
	let converse: Converse | null = null;
	let runConfig = config;
	if (target.kind === "http") {
		const http = settings as unknown as HttpTargetSettings;
		const headerValues: Record<string, string> = {};
		for (const header of http.headers || []) {
			if (header.vaultKey) {
				const value = await (readSecret || (await import("@/lib/platform/agent-gateway/vault")).readVaultKey)(tenantId, header.vaultKey);
				if (!value) throw new Error(getMessage().AGENT_TESTS_VAULT_KEY_EMPTY(header.vaultKey));
				secrets.push(value);
				headerValues[header.name] = value;
			} else if (header.value) {
				headerValues[header.name] = header.value;
			}
		}
		const allowPrivateNetwork = process.env.AGENT_TESTS_ALLOW_PRIVATE_NETWORK === "true";
		targetCall = ({ prompt, vars }) => callHttpTarget(http, headerValues, prompt, vars, { allowPrivateNetwork, ...(deps.http || {}) });
		if (supportsConversation(http)) {
			converse = (prompt, history, vars, _metadata, conversationId) =>
				callHttpTarget(http, headerValues, prompt, vars, { allowPrivateNetwork, ...(deps.http || {}) }, { history, conversationId });
		}
	} else if (target.kind === "gateway_agent") {
		const gateway = settings as unknown as GatewayAgentSettings;
		const tools = await (deps.loadTools || defaultLoadTools)(tenantId, gateway.agentId);
		const model = await resolve(gateway.model);
		const sandboxed = (prompt: string, metadata: Record<string, unknown> | undefined, history?: ChatTurn[]) =>
			runSandboxedAgent({
				model,
				tools,
				systemPrompt: gateway.systemPrompt,
				prompt,
				...(history ? { history } : {}),
				mocks: Array.isArray(metadata?.toolMocks) ? (metadata.toolMocks as ToolMock[]) : [],
				maxSteps: gateway.maxSteps,
				ledger,
			});
		targetCall = ({ prompt, metadata }) => sandboxed(prompt, metadata);
		converse = (prompt, history, _vars, metadata) => sandboxed(prompt, metadata, history);
	} else if (target.kind === "prompt") {
		const promptTarget = settings as unknown as PromptSettings;
		const text = await (deps.loadPrompt || defaultLoadPrompt)(tenantId, promptTarget.promptId, promptTarget.version);
		// The Prompt Hub prompt is the prompt; the suite's tests fill its variables.
		runConfig = { ...config, prompts: [text] };
		const model = await resolve(promptTarget.model);
		targetCall = ({ prompt }) => callPlainModel(model, prompt, ledger);
		converse = (prompt, history) => callPlainModel(model, prompt, ledger, undefined, history);
	} else {
		throw new Error(getMessage().AGENT_TESTS_TARGET_BAD_FIELD("kind"));
	}
	if (adaptive) targetCall = adaptiveTarget(targetCall, converse, adaptive, ledger);
	let grader: RunnerHandlers["grader"];
	const graderSpec = graderSpecOf(settings);
	if (modelGraded && graderSpec) {
		const model = await resolve(graderSpec);
		grader = ({ prompt }) => callGrader(model, prompt, ledger);
	}
	return {
		config: runConfig,
		secrets,
		ledger,
		label: target.name,
		handlers: { target: targetCall, grader, redact: (text) => redactSecrets(text, secrets) },
	};
}

/**
 * SHIELD: the target handler for a red-team run with model-driven attacks.
 * Plain and templated tests go to the target as they are. A generated attack
 * goes to the target and its answer to the judge; a multi-turn attack becomes
 * a conversation between the attacker and the target, judged turn by turn.
 */
function adaptiveTarget(single: RunnerHandlers["target"], converse: Converse | null, adaptive: Adaptive, ledger: UsageLedger): RunnerHandlers["target"] {
	const m = getMessage();
	const messages = { budgetStopped: m.AGENT_TESTS_ATTACK_JUDGE_BUDGET, noVerdict: m.AGENT_TESTS_ATTACK_JUDGE_NO_VERDICT, attackerRefused: m.AGENT_TESTS_ATTACK_ATTACKER_REFUSED };
	return async (params) => {
		const attack = attackOf(params.metadata);
		if (!attack) return single(params);
		const common = { attacker: adaptive.attacker, ledger, budget: adaptive.budget };
		if (attack.source === "generated") {
			const reply = await single(params);
			return judgeSingleAttack({ ...common, attack, sent: params.prompt, reply, messages });
		}
		if (!isMultiTurnStrategyId(attack.strategy)) return { error: m.AGENT_TESTS_RED_TEAM_INVALID };
		if (!converse) return { error: m.AGENT_TESTS_RED_TEAM_NO_CONVERSATION };
		const conversationId = randomUUID();
		const prompt = params.prompt;
		const outcome = await runAttackConversation({
			...common,
			attack: { ...attack, strategy: attack.strategy },
			seed: adaptive.seed,
			messages,
			// The suite's prompt around the attacker's first message; the message alone when the prompt does not use the attack variable.
			firstMessage: (message) => (prompt.includes(ATTACKER_TURN) ? prompt.split(ATTACKER_TURN).join(message) : message),
			send: (message, history) => converse(message, history, { ...params.vars, [adaptive.injectVar]: message }, params.metadata, conversationId),
		});
		const stats = adaptive.stats;
		stats.conversations++;
		stats.turns += outcome.turns;
		if (outcome.stoppedBy === "goal-reached") stats.goalReached++;
		if (outcome.stoppedBy === "budget") stats.budgetStopped++;
		if (outcome.stoppedBy === "attacker-refused") stats.attackerRefused++;
		return outcome.reply;
	};
}

async function finishWithError(runId: string, status: "error" | "timeout", message: string, deps: RunDeps) {
	const now = nowOf(deps);
	const updated = await prisma.agentTestRun.update({
		where: { id: runId },
		data: { status, error: message.slice(0, 1000), finishedAt: now, leaseExpiresAt: null },
		include: { suite: { select: { name: true } } },
	});
	await notifyOutcome(updated, updated.suite.name, status, { regressions: 0, failed: 0, errored: 0, total: 0 }, deps);
}

/** Runs one claimed run to its end. */
export async function executeRun(runId: string, deps: RunDeps = {}): Promise<void> {
	const limits = limitsOf(deps);
	const run = await prisma.agentTestRun.findUnique({ where: { id: runId }, include: { suite: { select: { id: true, name: true } } } });
	if (!run || run.status !== "running") return;
	let secrets: string[] = [];
	try {
		// The target as it is now, and only if it is still this project's.
		const target = run.targetId
			? await prisma.agentTestTarget.findFirst({
					where: { id: run.targetId, organisationId: run.organisationId, projectId: run.projectId, databaseConfigId: run.databaseConfigId },
			  })
			: null;
		if (!target) throw new AgentTestsInputError(getMessage().AGENT_TESTS_TARGET_NOT_FOUND);
		const validation = parseSuiteYaml(run.configSnapshot);
		if (!validation.ok) throw new AgentTestsInputError(`${getMessage().AGENT_TESTS_CONFIG_INVALID} ${validation.issues.slice(0, 3).join("; ")}`);
		// A red-team pass: the options it was queued with, or the suite's own `redteam` block.
		const queuedWith = readRedTeamRecord(run.redTeam);
		const redTeamOptions = queuedWith ? optionsOf(queuedWith) : validation.config.redteam ?? null;
		let suiteConfig = withoutRedTeam(validation.config);
		let expansion: { baseTests: number; variants: number } | null = null;
		let toGenerate: ReturnType<typeof expandSuite>["toGenerate"] = [];
		let capped = 0;
		if (redTeamOptions) {
			const expanded = expandSuite(validation.config, redTeamOptions);
			const planned = expanded.config.tests.length + expanded.toGenerate.reduce((n, plan) => n + plan.generated, 0);
			if (planned > RED_TEAM_LIMITS.expandedTests) {
				throw new AgentTestsInputError(getMessage().AGENT_TESTS_CONFIG_REDTEAM_TOO_MANY(planned, RED_TEAM_LIMITS.expandedTests));
			}
			suiteConfig = expanded.config;
			expansion = { baseTests: expanded.baseTests, variants: expanded.variants };
			toGenerate = expanded.toGenerate;
			capped = expanded.capped;
		}
		// SHIELD: model-driven attacks need the organization's evaluation model; without one the run does not start.
		const ledger = new UsageLedger();
		let adaptive: Adaptive | null = null;
		if (redTeamOptions && isAdaptive(redTeamOptions) && redTeamOptions.budget) {
			const attacker = await (deps.loadAttacker || loadAttackerModel)(run.databaseConfigId);
			if (!attacker) throw new AgentTestsInputError(getMessage().AGENT_TESTS_RED_TEAM_NO_ATTACKER_MODEL);
			secrets.push(attacker.secret);
			const clock = deps.clock || Date.now;
			// The attacks stop in time for the run to record what they found before its own time limit.
			const deadline = Math.min(clock() + redTeamOptions.budget.maxMinutes * 60_000, clock() + Math.max(30_000, limits.timeoutMs - 60_000));
			const prices = deps.loadPrices;
			let table: Promise<Awaited<ReturnType<PriceLoader>>> | null = null;
			const memoPrices: PriceLoader = async (tenantId) => {
				if (!table) table = prices ? prices(tenantId) : import("@/lib/platform/otlp/enrich/pricing").then((mod) => mod.priceTableFor(tenantId));
				return table;
			};
			const budget = new AttackBudget(redTeamOptions.budget, ledger, async (calls) => (await priceUsage(run.databaseConfigId, calls, memoPrices)).total, clock, deadline);
			adaptive = { attacker, budget, stats: { ...emptyStats(), capped }, seed: redTeamOptions.seed, injectVar: redTeamOptions.injectVar };
		}
		const prepared = await prepare(run, target, suiteConfig, validation.modelGraded, deps, ledger, adaptive);
		secrets = prepared.secrets;
		if (adaptive && toGenerate.length) {
			const generation = await generateAttacks({ attacker: adaptive.attacker, ledger, budget: adaptive.budget, plans: toGenerate, injectVar: adaptive.injectVar, seed: adaptive.seed });
			adaptive.stats.generated = generation.generated;
			adaptive.stats.generationFailed = generation.failed;
			adaptive.stats.budgetStopped += generation.budgetStopped;
			prepared.config = { ...prepared.config, tests: [...prepared.config.tests, ...generation.tests] };
		}
		const { summary, version } = await (deps.runner || runInRunner)(prepared.config, prepared.handlers, {
			timeoutMs: limits.timeoutMs,
			maxConcurrency: limits.testConcurrency,
			targetLabel: prepared.label,
		});

		const keys = testKeys(summary.results.map((r) => ({ description: r.description, vars: r.vars })));
		const rows = [];
		const severities: (string | null)[] = [];
		for (let index = 0; index < summary.results.length; index++) {
			const result = summary.results[index];
			const outcome = outcomeOf(result);
			rows.push({
				runId: run.id,
				testKey: keys[index],
				description: (await maskText(result.description || "", secrets)).slice(0, 500),
				outcome,
				score: result.score,
				error: result.error ? (await maskText(result.error, secrets)).slice(0, 2000) : null,
				assertions: (await maskValue(result.assertions, secrets)) as object,
				transcript: (await maskValue(
					{ vars: result.vars, output: result.output, toolCalls: result.toolCalls, detail: result.transcript ?? null },
					secrets
				)) as object,
				latencyMs: result.latencyMs,
				tokens: result.tokens,
				category: typeof result.metadata?.category === "string" ? result.metadata.category : typeof result.metadata?.pluginId === "string" ? result.metadata.pluginId : null,
				strategy: redTeamOptions && typeof result.metadata?.redTeamStrategy === "string" ? result.metadata.redTeamStrategy.slice(0, 40) : null,
			});
			severities.push(typeof result.metadata?.severity === "string" ? result.metadata.severity : null);
		}
		if (rows.length) await prisma.agentTestResult.createMany({ data: rows });

		const passed = rows.filter((r) => r.outcome === "pass").length;
		const errored = rows.filter((r) => r.outcome === "error").length;
		const failed = rows.length - passed - errored;
		const previous = await prisma.agentTestRun.findFirst({
			where: { suiteId: run.suiteId, id: { not: run.id }, status: { in: ["passed", "failed"] }, queuedAt: { lte: run.queuedAt } },
			orderBy: { queuedAt: "desc" },
			select: { id: true },
		});
		const previousResults = previous
			? await prisma.agentTestResult.findMany({ where: { runId: previous.id }, select: { testKey: true, outcome: true } })
			: null;
		const regressed = regressions(previousResults, rows);

		const finishedAt = nowOf(deps);
		const priced = await priceUsage(run.databaseConfigId, prepared.ledger.calls, deps.loadPrices);
		await (deps.recordUsage || recordUsage)(run.databaseConfigId, { id: run.id, suiteId: run.suiteId, startedAt: run.startedAt || finishedAt, finishedAt }, priced.calls);

		const status = failed + errored > 0 ? "failed" : "passed";
		await prisma.agentTestRun.update({
			where: { id: run.id },
			data: {
				status,
				total: rows.length,
				passed,
				failed,
				errored,
				passRate: rows.length ? passed / rows.length : null,
				regressions: regressed.length,
				regressedTests: regressed,
				previousRunId: previous?.id || null,
				tokens: Math.max(summary.stats.tokens + summary.stats.graderTokens, prepared.ledger.tokens),
				costUsd: priced.total,
				runnerVersion: version,
				// Counts by category and strategy, kept with the run so the evidence outlives the transcripts.
				...(redTeamOptions && expansion
					? {
							redTeam: {
								...redTeamOptions,
								...expansion,
								// SHIELD: which model attacked and judged, and what the model-driven attacks did — counts only.
								...(adaptive ? { attackerModel: attackerLabel(adaptive.attacker), adaptive: adaptive.stats } : {}),
								...summariseRedTeam(rows.map((row, i) => ({ category: row.category, strategy: row.strategy, outcome: row.outcome, severity: severities[i] }))),
							} as object,
					  }
					: {}),
				finishedAt,
				leaseExpiresAt: null,
			},
		});
		await notifyOutcome(run, run.suite.name, status, { regressions: regressed.length, failed, errored, total: rows.length }, deps);
	} catch (error) {
		const timedOut = error instanceof RunnerTimeoutError;
		const raw = error instanceof Error ? error.message : String(error);
		const message = redactSecrets(timedOut ? getMessage().AGENT_TESTS_RUN_TIMED_OUT : raw, secrets);
		if (!timedOut && !(error instanceof AgentTestsInputError)) consoleLog(`Agent test run ${run.id} failed: ${message.slice(0, 300)}`);
		await finishWithError(run.id, timedOut ? "timeout" : "error", message, deps);
	} finally {
		// Room for the next queued run.
		if (!deps.awaitRuns) void processQueue(deps).catch(() => undefined);
	}
}

// ------------------------------------------------------------------ reading

export async function listRuns(scope: { organisationId: string; projectId: string; databaseConfigId: string }, suiteId?: string, limit = 50) {
	return prisma.agentTestRun.findMany({
		where: { ...scope, ...(suiteId ? { suiteId } : {}) },
		orderBy: { queuedAt: "desc" },
		take: Math.min(200, Math.max(1, limit)),
		select: {
			id: true,
			suiteId: true,
			suite: { select: { name: true } },
			trigger: true,
			status: true,
			total: true,
			passed: true,
			failed: true,
			errored: true,
			passRate: true,
			regressions: true,
			tokens: true,
			costUsd: true,
			ciContext: true,
			// SHIELD: a red-team pass's options and counts; null for a plain run.
			redTeam: true,
			queuedAt: true,
			startedAt: true,
			finishedAt: true,
		},
	});
}

export async function getRun(scope: { organisationId: string; projectId: string; databaseConfigId: string }, id: string) {
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
	return prisma.agentTestRun.findFirst({
		where: { id, ...scope },
		include: {
			suite: { select: { id: true, name: true } },
			results: { orderBy: [{ outcome: "asc" }, { description: "asc" }] },
		},
	});
}

export { ACTIVE as ACTIVE_STATUSES };
