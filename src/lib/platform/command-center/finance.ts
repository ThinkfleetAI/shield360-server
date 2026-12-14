import prisma from "@/lib/prisma";
import type { BudgetCaller } from "@/lib/budgets/scope";
import type { BudgetView, ProjectForecast } from "@/lib/budgets/shared";
import type { SpendReport, SpendReportBreakdown } from "@/lib/platform/collector/spend-report";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";
import type { ChargebackStatement } from "@/lib/platform/finance/chargeback/shared";
import type { CloudSpend } from "@/lib/platform/spend/cloud-read";
import type { AppCostReport } from "@/lib/platform/spend/app-cost-shared";
import type { CostOfCodeReport } from "@/lib/platform/cost-of-code/types";
import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import { periodAt } from "@/lib/budgets/period";
import { ackKey } from "@/lib/platform/command-center/acknowledgements";
import { cached } from "@/lib/platform/command-center/cache";
import type {
	FinanceBudgetRow,
	FinanceCommandCenter,
	FinanceDriver,
	FinanceProjectRow,
	FinanceSpike,
	FinanceSpikeDimension,
	FinanceUnowned,
	MoneyBasis,
	Trend,
} from "@/lib/platform/command-center/types";
import { consoleLog } from "@/utils/log";

// SHIELD: business command centers — Finance. What a finance reader needs to
// see now and act on, for the caller's current project and environment, in
// one read:
//
//   1. what the cloud is costing (connected cloud bills, month so far);
//   2. how expensive the code is (model calls the apps' code makes, the
//      servers running them, and the waste found in it);
//   3. what AI is costing (the cost ledger — the figure Finance, Costs and
//      Home all show — split into billed and estimated);
//   4. what each project costs (the chargeback statement's ledgers, added up
//      per project, for a reader who may see the whole organisation).
//
// Then what needs attention: budgets heading over, spend spikes by app,
// model, tool, team or person, spend no cost centre owns, and paid AI plans no
// company subscription covers.
//
// Nothing here prices anything: every figure is one an existing read already
// gives, labelled with its basis and window. The heavy reads are cached per
// database config for a short while (cache.ts); what the person may do is
// worked out on every request.

const FINANCE_TTL_MS = 2 * 60_000;
const PREVIOUS_TTL_MS = 30 * 60_000;
const PROJECTS_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 10 * 60_000;
// Past its ttl a figure is still shown for this long while one refresh runs behind it.
const STALE_MS = 60 * 60_000;
// A part that failed (a read over ClickHouse's per-query cap, say) is not read again for this long.
const FAIL_MS = 5 * 60_000;
/**
 * How long the page waits for a part other than the month's ledger. Past it
 * the part shows as unavailable while its read carries on and fills the cache
 * for the next load, so one slow read does not hold up the whole page.
 */
export const PART_DEADLINE_MS = 4_000;
const CODE_WINDOW_DAYS = 7;
const DAY_MS = 86_400_000;
const TOP = 5;

/** A spike is current ≥ SPIKE_RATIO × previous and at least SPIKE_MIN_INCREASE more; new spend counts from NEW_SPEND_MIN. */
export const SPIKE_RATIO = 2;
export const SPIKE_MIN_INCREASE = 25;
export const NEW_SPEND_MIN = 100;
export const MAX_SPIKES = 8;

const round = (v: number) => Math.round((Number(v) || 0) * 100) / 100;
const iso = (d: Date) => d.toISOString();

export function trendOf(current: number, previous: number | null | undefined): Trend | null {
	if (previous === null || previous === undefined) return null;
	return { previous: round(previous), change: previous > 0 ? (current - previous) / previous : null };
}

/** Spend spikes in one dimension: rows whose spend this window is far over the window before. */
export function detectSpikes(dimension: FinanceSpikeDimension, current: { key: string; amount: number }[], previous: { key: string; amount: number }[]): FinanceSpike[] {
	const before = new Map(previous.map((row) => [row.key, row.amount]));
	const out: FinanceSpike[] = [];
	for (const row of current) {
		if (!row.key) continue;
		const prev = before.get(row.key) ?? 0;
		const now = row.amount;
		if (prev <= 0) {
			if (now >= NEW_SPEND_MIN) out.push({ key: `${dimension}:${row.key}`, dimension, name: row.key, current: round(now), previous: 0, ratio: null });
			continue;
		}
		if (now >= prev * SPIKE_RATIO && now - prev >= SPIKE_MIN_INCREASE) out.push({ key: `${dimension}:${row.key}`, dimension, name: row.key, current: round(now), previous: round(prev), ratio: now / prev });
	}
	return out;
}

/** The biggest spikes first (by money added), without the ones marked expected (`expected` holds stored keys, acknowledgements.ts ackKey). */
export function rankSpikes(spikes: FinanceSpike[], expected: Set<string>): FinanceSpike[] {
	return spikes
		.filter((s) => !expected.has(ackKey(s.key)))
		.sort((a, b) => b.current - b.previous - (a.current - a.previous))
		.slice(0, MAX_SPIKES);
}

/** Usage billed by the token, per row: what moves with use (seats do not). */
const usageRows = (breakdown: SpendReportBreakdown | undefined) => (breakdown?.rows ?? []).map((r) => ({ key: r.key, amount: Number(r.chargedCost) || 0 }));

/**
 * The month-end estimate: the ledger so far plus what the budget forecast
 * expects for the rest of the month (its point less what it has counted so
 * far), never less than the ledger so far.
 */
export function forecastMonthEnd(ledgerTotal: number, forecast: ProjectForecast | null): { point: number; low: number; high: number } | null {
	if (!forecast) return null;
	const f = forecast.forecast.total;
	if (!f || (f.method.kind === "no_usage" && ledgerTotal <= 0)) return null;
	const spent = forecast.spent.total;
	const rest = (v: number) => Math.max(0, v - spent);
	return { point: round(ledgerTotal + rest(f.point)), low: round(ledgerTotal + rest(f.low)), high: round(ledgerTotal + rest(f.high)) };
}

/** Departments and vendor keys with spend that no cost centre owns. */
export function unownedSpend(ledger: Pick<FinanceLedger, "byDepartment" | "byKey">, mapped: { kind: string; value: string }[]): FinanceUnowned[] {
	const owned = new Set(mapped.map((m) => `${m.kind}\u0000${m.value}`));
	const rows: FinanceUnowned[] = [];
	for (const d of ledger.byDepartment ?? []) {
		if (d.amount > 0 && d.key && !owned.has(`department\u0000${d.key}`)) rows.push({ kind: "department", value: d.key, label: d.label || d.key, amount: round(d.amount) });
	}
	for (const k of ledger.byKey ?? []) {
		if (k.amount > 0 && k.key && !owned.has(`api_key\u0000${k.key}`)) rows.push({ kind: "api_key", value: k.key, label: k.label || k.key, amount: round(k.amount) });
	}
	return rows.sort((a, b) => b.amount - a.amount);
}

export function budgetRow(b: BudgetView): FinanceBudgetRow {
	const snap = b.snapshot;
	const spent = snap ? snap.spent : 0;
	const rules = (b.enforcement?.rules ?? []).map((r) => ({ atPercent: r.atPercent, action: r.action, ...(r.requestsPerMinute ? { requestsPerMinute: r.requestsPerMinute } : {}) }));
	return {
		id: b.id,
		name: b.name,
		scopeLabel: b.scopeLabel || b.scopeValue || "",
		amount: b.amountUsd,
		spent: round(spent),
		forecast: snap ? round(snap.forecast.point) : null,
		percent: snap ? Math.round(snap.percent) : 0,
		status: b.status,
		basis: b.basis,
		thresholds: b.thresholds,
		capped: rules.some((r) => r.action === "block" && r.atPercent <= 100),
		rules,
		ownerEmail: b.ownerEmail,
	};
}

/** The statement's ledgers added up per project, with each project's change on the window before. */
export function projectRows(statement: Pick<ChargebackStatement, "ledgers">, previous: Map<string, number | null>, currentProjectId: string): FinanceProjectRow[] {
	const byProject = new Map<string, FinanceProjectRow & { prev: number | null }>();
	for (const l of statement.ledgers) {
		const key = l.projectId ?? l.projectName;
		const row = byProject.get(key) ?? { projectId: l.projectId, projectName: l.projectName, environments: 0, total: 0, estimated: 0, trend: null, current: l.projectId === currentProjectId, prev: 0 };
		row.environments += 1;
		row.total += l.total;
		row.estimated += l.estimated;
		const p = previous.get(l.tenantId);
		row.prev = row.prev === null || p === null || p === undefined ? null : row.prev + p;
		byProject.set(key, row);
	}
	return Array.from(byProject.values())
		.map(({ prev, ...row }) => ({ ...row, total: round(row.total), estimated: round(row.estimated), trend: trendOf(row.total, prev) }))
		.sort((a, b) => b.total - a.total);
}

const basisOf = (estimated: number, total: number): MoneyBasis => (estimated <= 0 ? "billed" : estimated >= total - 0.005 ? "estimated" : "mixed");

// ------------------------------------------------------------------ reads

export type FinanceReadDeps = {
	zone: (organisationId: string) => Promise<string>;
	period: (zone: string, now: Date) => { key: string; start: Date; end: Date; days: string[] };
	spendReport: (tenantId: string, window: { start: Date; end: Date }, zone: string) => Promise<SpendReport>;
	ledger: (tenantId: string, window: { start: Date; end: Date }, zone: string, report?: Promise<SpendReport>) => Promise<FinanceLedger>;
	budgets: (caller: BudgetCaller) => Promise<BudgetView[]>;
	forecast: (caller: BudgetCaller) => Promise<ProjectForecast>;
	cloud: (tenantId: string, window: { start: Date; end: Date }) => Promise<CloudSpend>;
	apps: (tenantId: string, window: { start: Date; end: Date }) => Promise<AppCostReport>;
	code: (tenantId: string, window: { start: Date; end: Date }) => Promise<CostOfCodeReport>;
	compute: (tenantId: string, window: { start: Date; end: Date }) => Promise<ComputeCostReport>;
	statement: (organisationId: string, userId: string, month: string, readLedger: (tenantId: string, window: { start: Date; end: Date }, zone: string) => Promise<FinanceLedger>) => Promise<ChargebackStatement>;
	costCentres: (organisationId: string) => Promise<{ id: string; name: string; code: string; mappings: { kind: string; value: string }[] }[]>;
	expected: (databaseConfigId: string, periodKey: string) => Promise<string[]>;
	/** For tests: overrides PART_DEADLINE_MS. */
	deadlineMs?: number;
};

export const liveFinanceDeps: FinanceReadDeps = {
	zone: async (organisationId) => (await import("@/lib/budgets/service")).organisationTimeZone(organisationId),
	period: (zone, now) => periodAt("monthly", now, zone),
	spendReport: async (tenantId, window, zone) => (await import("@/lib/platform/collector/spend-report")).getSpendReport(window, tenantId, {}, zone),
	ledger: async (tenantId, window, zone, report) => (await import("@/lib/platform/finance/ledger")).financeLedger(tenantId, window, zone, report ? { report } : {}),
	budgets: async (caller) => (await (await import("@/lib/budgets/service")).listBudgets(caller)).budgets,
	forecast: async (caller) => (await import("@/lib/budgets/service")).projectForecast(caller),
	cloud: async (tenantId, window) => (await import("@/lib/platform/spend/cloud-read")).cloudSpend(tenantId, window),
	apps: async (tenantId, window) => (await import("@/lib/platform/spend/app-cost")).readApplicationCosts(tenantId, window),
	code: async (tenantId, window) => (await import("@/lib/platform/cost-of-code/queries")).costOfCode(tenantId, window, { canReadAiCode: false }),
	compute: async (tenantId, window) => (await import("@/lib/platform/compute-cost/read")).readComputeCosts(tenantId, window),
	statement: async (organisationId, userId, month, readLedger) =>
		(await import("@/lib/platform/finance/chargeback/statement")).chargebackStatement({ organisationId, userId, canManage: false }, month, { readLedger }),
	costCentres: async (organisationId) =>
		prisma.costCentre.findMany({
			where: { organisationId },
			select: { id: true, name: true, code: true, mappings: { select: { kind: true, value: true } } },
			orderBy: [{ code: "asc" }],
			take: 500,
		}),
	expected: async (databaseConfigId, periodKey) => (await import("@/lib/platform/command-center/acknowledgements")).expectedKeys(databaseConfigId, "spend_spike", periodKey),
};

export type FinanceViewer = {
	canReadBudgets: boolean;
	canManageBudgets: boolean;
	canManageCosts: boolean;
	/** May read every project's spend (costs.read held organisation-wide). */
	organisationWide: boolean;
};

/** A part that may fail or be slow: null (and named in `unavailable`) when it fails or misses the deadline. */
function soft<T>(what: string, unavailable: string[], promise: Promise<T>, deadlineMs = 0): Promise<T | null> {
	let settled = false;
	const give = (reason: string) => {
		if (settled) return null;
		settled = true;
		unavailable.push(what);
		consoleLog(`Finance command center: ${what} ${reason}`);
		return null;
	};
	const read = promise.then(
		(v) => {
			settled = true;
			return v;
		},
		(err) => give(`could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`)
	);
	if (deadlineMs <= 0) return read;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(give(`was not ready in ${deadlineMs} ms; shown on a later load`)), deadlineMs);
		timer.unref?.();
	});
	return Promise.race([read, late]).finally(() => clearTimeout(timer));
}

export async function financeCommandCenter(caller: BudgetCaller, viewer: FinanceViewer, now = new Date(), deps: FinanceReadDeps = liveFinanceDeps): Promise<FinanceCommandCenter> {
	const tenant = caller.databaseConfigId;
	const zone = await deps.zone(caller.organisationId);
	const period = deps.period(zone, now);
	const window = { start: period.start, end: now };
	const span = Math.max(window.end.getTime() - window.start.getTime(), DAY_MS / 24);
	const previousWindow = { start: new Date(window.start.getTime() - span), end: window.start };
	const codeWindow = { start: new Date(now.getTime() - CODE_WINDOW_DAYS * DAY_MS), end: now };
	const unavailable: string[] = [];
	const deadline = deps.deadlineMs ?? PART_DEADLINE_MS;
	const t = now.getTime();

	// The month so far: one spend report, shared with the ledger.
	// The month so far — the one part the page cannot do without — is waited for.
	const mainRead = cached(`finance:${tenant}:${period.key}`, FINANCE_TTL_MS, async () => {
		const report = deps.spendReport(tenant, window, zone);
		const [ledger, spend] = await Promise.all([deps.ledger(tenant, window, zone, report), report]);
		return { ledger, report: spend };
	}, t, STALE_MS);
	// Every other heavy part gets the deadline, and a failure is remembered for FAIL_MS.
	const part = <T,>(what: string, key: string, ttl: number, load: () => Promise<T>) => soft(what, unavailable, cached(key, ttl, load, t, STALE_MS, FAIL_MS), deadline);

	// 4. Per project: every environment's ledger, as the chargeback statement adds them up. Started
	// alongside the rest; the caller's own environment reuses the month's ledger.
	const previousTotals = new Map<string, number | null>();
	const readLedger = async (tenantId: string, w: { start: Date; end: Date }, z: string) => {
		const l = tenantId === tenant ? (await mainRead).ledger : await deps.ledger(tenantId, w, z);
		previousTotals.set(tenantId, l.previousTotal);
		return l;
	};
	const statementRead = viewer.organisationWide
		? part("projects", `finance-projects:${caller.organisationId}:${period.key}`, PROJECTS_TTL_MS, async () => {
				const s = await deps.statement(caller.organisationId, caller.userId, period.key, readLedger);
				return { s, previous: new Map(previousTotals) };
			})
		: Promise.resolve(null);

	const [main, previous, budgets, forecast, cloud, apps, code, compute, centres, expected, statement] = await Promise.all([
		mainRead,
		part("previous", `finance-prev:${tenant}:${period.key}`, PREVIOUS_TTL_MS, () => deps.spendReport(tenant, previousWindow, zone)),
		viewer.canReadBudgets ? soft("budgets", unavailable, deps.budgets(caller)) : Promise.resolve(null),
		part("forecast", `finance-forecast:${tenant}`, FINANCE_TTL_MS, () => deps.forecast(caller)),
		part("cloud", `finance-cloud:${tenant}:${period.key}`, CODE_TTL_MS, () => deps.cloud(tenant, window)),
		part("apps", `finance-apps:${tenant}:${period.key}`, CODE_TTL_MS, () => deps.apps(tenant, window)),
		part("code", `finance-code:${tenant}`, CODE_TTL_MS, () => deps.code(tenant, codeWindow)),
		part("compute", `finance-compute:${tenant}`, CODE_TTL_MS, () => deps.compute(tenant, codeWindow)),
		soft("cost_centres", unavailable, deps.costCentres(caller.organisationId)),
		soft("expected", unavailable, deps.expected(tenant, period.key)),
		statementRead,
	]);
	const { ledger, report } = main;

	let projects: FinanceCommandCenter["projects"] = { available: false, reason: "no_permission", rows: [], total: 0, skipped: 0 };
	if (viewer.organisationWide) {
		projects = statement
			? { available: true, reason: null, rows: projectRows(statement.s, statement.previous, caller.projectId), total: round(statement.s.total), skipped: statement.s.skipped.length }
			: { available: false, reason: "unavailable", rows: [], total: 0, skipped: 0 };
	}

	const enabled = (budgets ?? []).filter((b) => b.enabled);
	const budgetRows = enabled.map(budgetRow);
	const own = enabled.find((b) => b.scopeType === "project" && b.period === "monthly");
	const projectBudget = own ? budgetRow(own) : null;
	const expectedSet = new Set(expected ?? []);

	// Spikes: usage this month so far against the same span before.
	const spikes = rankSpikes(
		[
			...detectSpikes("app", (apps?.apps ?? []).map((a) => ({ key: a.app, amount: a.amount })), (apps?.apps ?? []).map((a) => ({ key: a.app, amount: a.previous }))),
			...(previous
				? [
						...detectSpikes("model", usageRows(report.byModel), usageRows(previous.byModel)),
						...detectSpikes("tool", usageRows(report.byTool), usageRows(previous.byTool)),
						...detectSpikes("team", usageRows(report.byDepartment), usageRows(previous.byDepartment)),
						...detectSpikes("person", usageRows(report.byPerson), usageRows(previous.byPerson)),
					]
				: []),
		],
		expectedSet
	);

	const mapped = (centres ?? []).flatMap((c) => c.mappings);
	const unowned = unownedSpend(ledger, mapped);
	const unapprovedTools = (report.shadow?.items ?? [])
		.filter((item) => item.kind === "plan" && item.status === "shadow")
		.map((item) => ({ name: item.name, vendor: item.vendor, people: item.people.length, value: round(item.value) }))
		.sort((a, b) => b.people - a.people || b.value - a.value)
		.slice(0, TOP);

	const prevModels = new Map((previous?.byModel.rows ?? []).map((r) => [r.key, r.withSubscriptions]));
	const est = ledger.estimated;
	const cloudConnected = !!cloud?.connected;
	const fc = forecastMonthEnd(ledger.total, forecast);
	const daysElapsed = Math.max(1, Math.ceil((now.getTime() - period.start.getTime()) / DAY_MS));

	return {
		generatedAt: iso(now),
		currency: ledger.currency,
		zone,
		period: { key: period.key, start: iso(period.start), end: iso(now), monthEnd: iso(period.end), daysElapsed, daysInMonth: period.days.length },
		previousWindow: { start: iso(previousWindow.start), end: iso(previousWindow.end) },
		ai: {
			total: { amount: round(ledger.total), basis: basisOf(est, ledger.total), window: { start: iso(window.start), end: iso(window.end) } },
			billed: round(ledger.total - est),
			estimated: round(est),
			billedShare: ledger.billedShare,
			previousTotal: ledger.previousTotal === null ? null : round(ledger.previousTotal),
			reconciles: !!ledger.checks?.partsSumToTotal,
			vendors: ledger.byVendor.slice(0, TOP).map((v) => ({ key: v.key, label: v.label, amount: round(v.amount), trend: null, basis: basisOf(v.estimated, v.amount) })),
		},
		forecast: fc ? { amount: fc.point, low: fc.low, high: fc.high, basis: "forecast", window: { start: iso(period.start), end: iso(period.end) } } : null,
		budget: projectBudget,
		cloud: {
			connected: cloudConnected,
			total: cloudConnected && cloud ? { amount: round(cloud.total), basis: "billed", window: { start: iso(window.start), end: iso(window.end) } } : null,
			ai: round(cloud?.ai.amount ?? 0),
			infrastructure: round(Math.max(0, (cloud?.total ?? 0) - (cloud?.ai.amount ?? 0))),
			providers: (cloud?.byProvider ?? []).slice(0, TOP).map((p) => ({ key: `${p.source}:${p.product}`, label: p.product || p.source, amount: round(p.amount) })),
			services: (cloud?.byService ?? []).slice(0, TOP).map((s) => ({ key: `${s.product}:${s.service}`, label: s.service, amount: round(s.amount), ai: s.ai })),
			daily: (cloud?.byDay ?? []).map((d) => round(d.amount)),
		},
		code: {
			available: !!code || !!compute,
			window: { start: iso(codeWindow.start), end: iso(codeWindow.end) },
			modelCalls: round(code?.totals.cost ?? 0),
			compute: compute && !compute.empty ? round(compute.totals.cost) : null,
			computeMonthly: compute && !compute.empty ? round(compute.totals.monthly) : null,
			savings: { low: round((code?.savings.monthlyLow ?? 0) + (compute && !compute.empty ? compute.totals.monthlySaving : 0)), high: round((code?.savings.monthlyHigh ?? 0) + (compute && !compute.empty ? compute.totals.monthlySaving : 0)) },
			findings: code?.findings.length ?? 0,
			services: servicesOf(code),
		},
		projects,
		attention: {
			budgets: budgetRows.filter((b) => b.status === "over" || b.status === "at_risk").slice(0, TOP),
			spikes,
			expected: expectedSet.size,
			unowned: unowned.slice(0, TOP),
			unownedTotal: round(ledger.unattributed),
			unassignedSeats: round(ledger.waste.unassignedSeatCost),
			unapprovedTools,
		},
		drivers: {
			apps: (apps?.apps ?? [])
				.slice()
				.sort((a, b) => b.amount - a.amount)
				.slice(0, TOP)
				.map((a) => ({ key: a.app, label: a.app, amount: round(a.amount), trend: trendOf(a.amount, a.previous), daily: a.daily, basis: "estimated" as const })),
			models: (report.byModel.rows ?? [])
				.slice()
				.sort((a, b) => b.withSubscriptions - a.withSubscriptions)
				.slice(0, TOP)
				.map((r) => ({ key: r.key, label: r.key, amount: round(r.withSubscriptions), trend: previous ? trendOf(r.withSubscriptions, prevModels.get(r.key) ?? 0) : null, basis: "estimated" as const })),
			teams: ledger.byDepartment.slice(0, TOP).map((d) => ({ key: d.key, label: d.label, amount: round(d.amount), trend: null, basis: basisOf(d.estimated, d.amount) })),
		},
		costCentres: (centres ?? []).map(({ id, name, code: c }) => ({ id, name, code: c })),
		budgets: { total: budgetRows.length, atRisk: budgetRows.filter((b) => b.status === "at_risk").length, over: budgetRows.filter((b) => b.status === "over").length },
		setup: {
			spend: ledger.total > 0,
			budget: !!projectBudget,
			cloud: cloudConnected,
			costCentres: (centres ?? []).length > 0,
			apps: (apps?.apps ?? []).length > 0,
		},
		can: { manageBudgets: viewer.canManageBudgets, manageCosts: viewer.canManageCosts, markExpected: viewer.canManageCosts, export: true },
		unavailable,
	};
}

function servicesOf(code: CostOfCodeReport | null): FinanceDriver[] {
	if (!code) return [];
	const by = new Map<string, number>();
	for (const p of code.paths) by.set(p.service, (by.get(p.service) ?? 0) + (Number(p.cost) || 0));
	return Array.from(by.entries())
		.sort((a, b) => b[1] - a[1])
		.slice(0, TOP)
		.map(([service, amount]) => ({ key: service, label: service, amount: round(amount), trend: null, basis: "estimated" as const }));
}
