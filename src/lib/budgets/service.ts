import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isValidTimeZone } from "@/lib/timezone";
import { BudgetError, type BudgetCaller } from "@/lib/budgets/scope";
import { parseBudgetInput, type BudgetInput } from "@/lib/budgets/input";
import { SpendReader, liveSpendSources, measureProject, type SpendSources } from "@/lib/budgets/measure";
import type {
	BudgetList,
	BudgetOptions,
	BudgetSnapshot,
	BudgetStatus,
	BudgetView,
	BudgetsOverview,
	ProjectForecast,
} from "@/lib/budgets/shared";
import { consoleLog } from "@/utils/log";
import { storedEnforcement } from "@/lib/budgets/enforcement/input";
import { forgetLimits } from "@/lib/budgets/enforcement/limits";

// What the Budgets routes do, held to the caller's organisation, project and
// database config.
//
// Every read and write names all three in its WHERE clause, so an id from
// another organisation, project or environment is simply not found — a 404,
// never a 403 that would confirm it exists. The owner must be a member of the
// caller's organisation. Billing and seats stay organisation-scoped; a budget
// only reads the spend of the config it was made in.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const OPTIONS_WINDOW_DAYS = 30;

function requireId(id: unknown): string {
	if (typeof id !== "string" || !ID.test(id)) throw new BudgetError(getMessage().BUDGET_NOT_FOUND, 404);
	return id;
}

const inCaller = (caller: BudgetCaller) => ({
	organisationId: caller.organisationId,
	projectId: caller.projectId,
	databaseConfigId: caller.databaseConfigId,
});

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

type BudgetRecord = {
	id: string;
	name: string;
	scopeType: string;
	scopeValue: string | null;
	scopeLabel: string | null;
	period: string;
	amountUsd: number;
	basis: string;
	thresholds: number[];
	ownerUserId: string | null;
	enabled: boolean;
	enforcement?: unknown;
	status: string;
	snapshot: unknown;
	lastEvaluatedAt: Date | null;
	lastError: string | null;
	createdAt: Date;
	updatedAt: Date;
};

const isSnapshot = (value: unknown): value is BudgetSnapshot =>
	!!value && typeof value === "object" && typeof (value as BudgetSnapshot).periodKey === "string";

function toView(row: BudgetRecord, owners: Map<string, string>): BudgetView {
	return {
		id: row.id,
		name: row.name,
		scopeType: row.scopeType as BudgetView["scopeType"],
		scopeValue: row.scopeValue,
		scopeLabel: row.scopeLabel,
		period: row.period as BudgetView["period"],
		amountUsd: Number(row.amountUsd) || 0,
		basis: row.basis === "total" ? "total" : "charged",
		thresholds: row.thresholds || [],
		ownerUserId: row.ownerUserId,
		ownerEmail: row.ownerUserId ? (owners.get(row.ownerUserId) ?? null) : null,
		enabled: row.enabled,
		enforcement: storedEnforcement(row.enforcement),
		status: row.status as BudgetStatus,
		snapshot: isSnapshot(row.snapshot) ? row.snapshot : null,
		lastEvaluatedAt: iso(row.lastEvaluatedAt),
		lastError: row.lastError,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

async function ownerEmails(ids: (string | null)[]): Promise<Map<string, string>> {
	const wanted = Array.from(new Set(ids.filter((id): id is string => !!id)));
	if (!wanted.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, email: true } });
	return new Map(users.map((u) => [u.id, u.email]));
}

export async function organisationTimeZone(organisationId: string): Promise<string> {
	const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { timezone: true } });
	return isValidTimeZone(org?.timezone) ? org!.timezone! : "UTC";
}

// ------------------------------------------------------------------ reads

export async function listBudgets(caller: BudgetCaller): Promise<BudgetList> {
	const rows = (await prisma.budget.findMany({ where: inCaller(caller), orderBy: [{ createdAt: "asc" }] })) as BudgetRecord[];
	const owners = await ownerEmails(rows.map((r) => r.ownerUserId));
	return {
		canManage: caller.canManage,
		timeZone: await organisationTimeZone(caller.organisationId),
		budgets: rows.map((row) => toView(row, owners)),
	};
}

/** For the Home card: how many budgets in this project and config are over, or forecast to be. */
export async function budgetsOverview(organisationId: string, projectId: string, databaseConfigId: string): Promise<BudgetsOverview> {
	const where = { organisationId, projectId, databaseConfigId, enabled: true };
	const [total, atRisk, over] = await Promise.all([
		prisma.budget.count({ where }),
		prisma.budget.count({ where: { ...where, status: "at_risk" } }),
		prisma.budget.count({ where: { ...where, status: "over" } }),
	]);
	return { total, atRisk, over };
}

/** The whole project's month so far, and where it is heading, on both bases. */
export async function projectForecast(caller: BudgetCaller, sources: SpendSources = liveSpendSources, now = new Date()): Promise<ProjectForecast> {
	const zone = await organisationTimeZone(caller.organisationId);
	const reader = new SpendReader(sources, caller.databaseConfigId, zone);
	const { period, charged, total } = await measureProject(reader, now);
	return {
		periodKey: period.key,
		periodStart: period.start.toISOString(),
		periodEnd: period.end.toISOString(),
		timeZone: zone,
		spent: { charged: charged.spent, total: total.spent },
		forecast: { charged: charged.forecast, total: total.forecast },
	};
}

/** What a budget can be set on in this project, from the last 30 days of spend, and who can own one. */
export async function budgetOptions(caller: BudgetCaller, sources: SpendSources = liveSpendSources, now = new Date()): Promise<BudgetOptions> {
	const window = { start: new Date(now.getTime() - OPTIONS_WINDOW_DAYS * 86_400_000), end: now };
	const [report, keys, apps, members] = await Promise.all([
		sources.report(caller.databaseConfigId, window, {}, "UTC"),
		loadKeys(caller.databaseConfigId, window),
		// SHIELD: cost per app — best effort; a failed read leaves the list empty.
		sources.apps ? sources.apps(caller.databaseConfigId, window).catch(() => [] as string[]) : Promise.resolve([] as string[]),
		prisma.organisationUser.findMany({
			where: { organisationId: caller.organisationId },
			select: { user: { select: { id: true, email: true, name: true } } },
		}),
	]);
	const { NOT_IN_DIRECTORY } = await import("@/lib/platform/collector/spend-report");
	const keysOf = (rows: { key: string }[] | undefined) =>
		Array.from(new Set((rows || []).map((r) => r.key).filter((k) => typeof k === "string" && k.trim() !== ""))).sort((a, b) => a.localeCompare(b));
	return {
		people: [...(report.options?.people ?? [])],
		tools: keysOf(report.byTool?.rows),
		models: keysOf(report.byModel?.rows),
		teams: keysOf(report.byDepartment?.rows).filter((k) => k !== NOT_IN_DIRECTORY),
		apiKeys: keys,
		apps,
		owners: members
			.map((m) => m.user)
			.filter((u): u is { id: string; email: string; name: string | null } => !!u)
			.sort((a, b) => a.email.localeCompare(b.email)),
	};
}

async function loadKeys(tenantId: string, window: { start: Date; end: Date }): Promise<BudgetOptions["apiKeys"]> {
	try {
		const { attributeKeySpend } = await import("@/lib/platform/spend/attribution");
		const attribution = await attributeKeySpend(tenantId, window);
		// SHIELD: the vendor's name and id, never a character of the key.
		return attribution.keys.map((k) => ({
			id: k.keyId,
			label: [k.name || k.keyId, k.product].filter(Boolean).join(" · ") || k.keyId,
		}));
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------- changes

async function checkInput(caller: BudgetCaller, input: BudgetInput) {
	const m = getMessage();
	if (input.ownerUserId) {
		const member = await prisma.organisationUser.findFirst({
			where: { organisationId: caller.organisationId, userId: input.ownerUserId },
			select: { id: true },
		});
		if (!member) throw new BudgetError(m.BUDGET_INVALID_OWNER, 400);
	}
	if (input.scopeType === "team" && !(await teamsAvailable(caller.databaseConfigId))) {
		throw new BudgetError(m.BUDGET_TEAM_UNAVAILABLE, 400);
	}
}

/** Whether the connected directory gives anyone a department. */
async function teamsAvailable(tenantId: string): Promise<boolean> {
	try {
		const { departmentsByUser } = await import("@/lib/platform/identity/read");
		const departments = await departmentsByUser(tenantId);
		return Array.from(departments.values()).some((d) => d.trim() !== "");
	} catch {
		return false;
	}
}

/** Measure a changed budget now rather than at the next run; best effort, never holds the response. */
function evaluateSoon(caller: BudgetCaller, budgetId: string) {
	void import("@/lib/budgets/evaluate")
		.then(({ runBudgetEvaluation }) => runBudgetEvaluation({ sources: liveSpendSources }, { ...inCaller(caller), budgetId }))
		.catch((err) => consoleLog(`Budget ${budgetId} not evaluated: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

export async function createBudget(caller: BudgetCaller, body: unknown, options: { evaluate?: boolean } = {}): Promise<BudgetView> {
	const [err, input] = parseBudgetInput(body);
	if (err || !input) throw new BudgetError(err || getMessage().BUDGET_INVALID_BODY, 400);
	await checkInput(caller, input);
	const row = (await prisma.budget.create({
		data: { ...inCaller(caller), ...input, createdByUserId: caller.userId },
	})) as BudgetRecord;
	forgetLimits(caller.databaseConfigId);
	if (options.evaluate !== false && input.enabled) evaluateSoon(caller, row.id);
	return toView(row, await ownerEmails([row.ownerUserId]));
}

export async function updateBudget(caller: BudgetCaller, rawId: unknown, body: unknown, options: { evaluate?: boolean } = {}): Promise<BudgetView> {
	const m = getMessage();
	const id = requireId(rawId);
	const existing = (await prisma.budget.findFirst({ where: { id, ...inCaller(caller) } })) as BudgetRecord | null;
	if (!existing) throw new BudgetError(m.BUDGET_NOT_FOUND, 404);
	const base: BudgetInput = {
		name: existing.name,
		scopeType: existing.scopeType as BudgetInput["scopeType"],
		scopeValue: existing.scopeValue,
		scopeLabel: existing.scopeLabel,
		period: existing.period as BudgetInput["period"],
		amountUsd: Number(existing.amountUsd),
		basis: existing.basis === "total" ? "total" : "charged",
		thresholds: existing.thresholds,
		ownerUserId: existing.ownerUserId,
		enabled: existing.enabled,
		enforcement: storedEnforcement(existing.enforcement),
	};
	const [err, input] = parseBudgetInput(body, base);
	if (err || !input) throw new BudgetError(err || m.BUDGET_INVALID_BODY, 400);
	await checkInput(caller, input);

	// A budget on something else, or over another span, starts its alerts afresh.
	const remeasured =
		input.scopeType !== base.scopeType || input.scopeValue !== base.scopeValue || input.period !== base.period || input.basis !== base.basis;
	const data: Prisma.BudgetUpdateManyMutationInput = { ...input };
	if (remeasured) Object.assign(data, { snapshot: Prisma.DbNull, status: "no_data", alertState: {}, lastError: null });
	const { count } = await prisma.budget.updateMany({ where: { id, ...inCaller(caller) }, data });
	if (!count) throw new BudgetError(m.BUDGET_NOT_FOUND, 404);
	forgetLimits(caller.databaseConfigId);
	const row = (await prisma.budget.findFirst({ where: { id, ...inCaller(caller) } })) as BudgetRecord;
	if (options.evaluate !== false && input.enabled) evaluateSoon(caller, id);
	return toView(row, await ownerEmails([row.ownerUserId]));
}

export async function deleteBudget(caller: BudgetCaller, rawId: unknown): Promise<void> {
	const id = requireId(rawId);
	const { count } = await prisma.budget.deleteMany({ where: { id, ...inCaller(caller) } });
	if (!count) throw new BudgetError(getMessage().BUDGET_NOT_FOUND, 404);
	forgetLimits(caller.databaseConfigId);
}

/** The zone budget months and quarters follow, for the whole organisation. */
export async function setBudgetTimeZone(caller: BudgetCaller, body: unknown): Promise<{ timeZone: string }> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	const zone = (body as { timeZone?: unknown }).timeZone;
	if (!isValidTimeZone(zone)) throw new BudgetError(m.BUDGET_INVALID_TIME_ZONE, 400);
	await prisma.organisation.update({ where: { id: caller.organisationId }, data: { timezone: zone } });
	return { timeZone: zone };
}

/** Recalculate the caller's budgets now, raising what they cross. */
export async function evaluateNow(caller: BudgetCaller, sources: SpendSources = liveSpendSources) {
	const { runBudgetEvaluation } = await import("@/lib/budgets/evaluate");
	return runBudgetEvaluation({ sources }, inCaller(caller));
}
