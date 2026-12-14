import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isValidSchedule, nextRunAfter } from "@/lib/scheduler/schedule";
import { builtinSuite } from "./builtin";
import { parseSuiteYaml, type SuiteValidation } from "./config";
import { scopeOf, type AgentTestsContext } from "./scope";
import { AgentTestsInputError, findTarget, validateName } from "./targets";

// Suites: CRUD, always inside the caller's project and environment.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** More often than this would spend the customer's model budget faster than anyone reads the results. */
const MIN_SCHEDULE_MINUTES = 15;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** A schedule, or null for none. Refuses anything more frequent than every 15 minutes. */
export function validateSchedule(value: unknown, now = new Date()): string | null {
	if (value === undefined || value === null || value === "") return null;
	const m = getMessage();
	if (typeof value !== "string" || !isValidSchedule(value.trim())) throw new AgentTestsInputError(m.AGENT_TESTS_BAD_SCHEDULE);
	const schedule = value.trim();
	const first = nextRunAfter(schedule, now);
	const second = nextRunAfter(schedule, first);
	if (second.getTime() - first.getTime() < MIN_SCHEDULE_MINUTES * 60_000) throw new AgentTestsInputError(m.AGENT_TESTS_SCHEDULE_TOO_OFTEN(MIN_SCHEDULE_MINUTES));
	return schedule;
}

export class SuiteConfigError extends AgentTestsInputError {
	constructor(readonly issues: string[]) {
		super(getMessage().AGENT_TESTS_CONFIG_INVALID);
		this.name = "SuiteConfigError";
	}
}

export type SuiteValidator = (yaml: string) => Promise<SuiteValidation>;

/** The in-process checks. Routes add promptfoo's own schema check through the runner. */
export const localValidator: SuiteValidator = async (yaml) => parseSuiteYaml(yaml);

type SuiteInput = {
	name: string;
	description: string;
	config: string;
	targetId: string | null;
	schedule: string | null;
	enabled: boolean;
	builtinKey: string | null;
};

async function readInput(context: AgentTestsContext, input: unknown, validator: SuiteValidator): Promise<SuiteInput> {
	const m = getMessage();
	if (!isRecord(input)) throw new AgentTestsInputError(m.MALFORMED_INPUTS);
	let config = typeof input.config === "string" ? input.config : "";
	let builtinKey: string | null = null;
	let name = input.name;
	let description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
	if (typeof input.builtinKey === "string" && input.builtinKey) {
		const builtin = builtinSuite(input.builtinKey);
		if (!builtin) throw new AgentTestsInputError(m.AGENT_TESTS_BUILTIN_NOT_FOUND, 404);
		builtinKey = builtin.key;
		if (!config) config = builtin.yaml;
		if (!name) name = builtin.name;
		if (!description) description = builtin.description;
	}
	const validation = await validator(config);
	if (!validation.ok) throw new SuiteConfigError(validation.issues);
	let targetId: string | null = null;
	if (input.targetId !== undefined && input.targetId !== null && input.targetId !== "") {
		if (typeof input.targetId !== "string" || !(await findTarget(context, input.targetId))) {
			throw new AgentTestsInputError(m.AGENT_TESTS_TARGET_NOT_FOUND, 404);
		}
		targetId = input.targetId;
	}
	return {
		name: validateName(name),
		description,
		config,
		targetId,
		schedule: validateSchedule(input.schedule),
		enabled: input.enabled === undefined ? true : input.enabled === true,
		builtinKey,
	};
}

async function uniqueName(context: AgentTestsContext, name: string, exceptId?: string) {
	const clash = await prisma.agentTestSuite.findFirst({
		where: { databaseConfigId: context.databaseConfigId, name, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
		select: { id: true },
	});
	if (clash) throw new AgentTestsInputError(getMessage().AGENT_TESTS_NAME_TAKEN, 409);
}

export async function findSuite(context: AgentTestsContext, id: string) {
	if (!ID.test(id)) return null;
	return prisma.agentTestSuite.findFirst({ where: { id, ...scopeOf(context) } });
}

export async function listSuites(context: AgentTestsContext) {
	const suites = await prisma.agentTestSuite.findMany({
		where: scopeOf(context),
		orderBy: { name: "asc" },
		include: { target: { select: { id: true, name: true, kind: true } } },
	});
	// The latest finished run of each, for its pass rate and regression badge.
	const latest = await Promise.all(
		suites.map((suite) =>
			prisma.agentTestRun.findFirst({
				where: { suiteId: suite.id, status: { in: ["passed", "failed", "error", "timeout"] } },
				orderBy: { queuedAt: "desc" },
				select: { id: true, status: true, passRate: true, regressions: true, total: true, passed: true, finishedAt: true },
			})
		)
	);
	const active = await prisma.agentTestRun.findMany({
		where: { suiteId: { in: suites.map((s) => s.id) }, status: { in: ["queued", "running"] } },
		select: { id: true, suiteId: true, status: true },
	});
	return suites.map((suite, index) => ({
		id: suite.id,
		name: suite.name,
		description: suite.description,
		builtinKey: suite.builtinKey,
		target: suite.target,
		schedule: suite.schedule,
		nextRunAt: suite.nextRunAt,
		enabled: suite.enabled,
		createdAt: suite.createdAt,
		updatedAt: suite.updatedAt,
		latestRun: latest[index],
		activeRun: active.find((run) => run.suiteId === suite.id) || null,
	}));
}

export async function createSuite(context: AgentTestsContext, input: unknown, validator: SuiteValidator = localValidator, now = new Date()) {
	const data = await readInput(context, input, validator);
	await uniqueName(context, data.name);
	return prisma.agentTestSuite.create({
		data: {
			...scopeOf(context),
			...data,
			nextRunAt: data.schedule && data.enabled ? nextRunAfter(data.schedule, now) : null,
			createdByUserId: context.userId || "system",
		},
	});
}

export async function updateSuite(context: AgentTestsContext, id: string, input: unknown, validator: SuiteValidator = localValidator, now = new Date()) {
	const existing = await findSuite(context, id);
	if (!existing) return null;
	if (!isRecord(input)) throw new AgentTestsInputError(getMessage().MALFORMED_INPUTS);
	// A partial update keeps what it does not name.
	const merged = {
		name: existing.name,
		description: existing.description,
		config: existing.config,
		targetId: existing.targetId,
		schedule: existing.schedule,
		enabled: existing.enabled,
		...input,
		builtinKey: existing.builtinKey,
	};
	const data = await readInput(context, merged, validator);
	await uniqueName(context, data.name, existing.id);
	const scheduleChanged = data.schedule !== existing.schedule || data.enabled !== existing.enabled;
	return prisma.agentTestSuite.update({
		where: { id: existing.id },
		data: {
			...data,
			...(scheduleChanged ? { nextRunAt: data.schedule && data.enabled ? nextRunAfter(data.schedule, now) : null } : {}),
		},
	});
}

export async function deleteSuite(context: AgentTestsContext, id: string): Promise<boolean> {
	const existing = await findSuite(context, id);
	if (!existing) return false;
	await prisma.agentTestSuite.delete({ where: { id: existing.id } });
	return true;
}
