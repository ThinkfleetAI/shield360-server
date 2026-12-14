import type { BudgetCaller } from "@/lib/budgets/scope";
import type { SpendReport } from "@/lib/platform/collector/spend-report";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";
import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import type { AiCodeSummary } from "@/lib/platform/ai-code/queries";
import type { EnvironmentLedgers } from "@/lib/platform/finance/chargeback/statement";
import { cached } from "@/lib/platform/command-center/cache";
import { consoleLog } from "@/utils/log";
import { APP_REPOSITORY_HOURS, APP_REPOSITORY_QUERY_SECONDS, appRepositoriesFrom, appRepositoriesQuery } from "./app-repositories";
import { composeRepoCosts, type RepoCostInput } from "./compose";
import { groupProjects } from "./projects";
import type { RepoCostReport, RepoProjects } from "./shared";

// SHIELD: cost by repository — the reads behind Costs → Repositories.
//
// Every part is a read another page already makes: the spend report and the
// cost ledger built from it (one spend report, shared), Costs → Compute, AI
// code's summary, and each environment's ledger for the per-project view.
// The only new read is which repository each app is built from, over the last
// few hours of spans (app-repositories.ts). Parts are cached per database
// config (or organisation) and window, never per person; what a person may
// see — AI code, other projects — is applied on each request. A part that
// cannot be read leaves its column marked unavailable instead of failing the
// page.

/** Window edges are rounded down to this, so repeated loads share a cached read. */
export const WINDOW_STEP_MS = 5 * 60_000;
/** The longest window the tab reads. */
export const MAX_REPO_WINDOW_DAYS = 92;
const TTL_MS = 5 * 60_000;
const STALE_MS = 10 * 60_000;
const APP_REPOS_TTL_MS = 30 * 60_000;
const PROJECTS_TTL_MS = 15 * 60_000;

export type RepoCostViewer = { canReadAiCode: boolean; organisationWide: boolean };

export type RepoCostDeps = {
	zone: (organisationId: string) => Promise<string>;
	spendReport: (tenantId: string, window: { start: Date; end: Date }, zone: string) => Promise<SpendReport>;
	ledger: (tenantId: string, window: { start: Date; end: Date }, zone: string, report?: Promise<SpendReport>) => Promise<FinanceLedger>;
	compute: (tenantId: string, window: { start: Date; end: Date }) => Promise<ComputeCostReport>;
	appRepositories: (tenantId: string, window: { start: Date; end: Date }) => Promise<Map<string, string>>;
	aiCode: (tenantId: string, projectId: string, window: { start: Date; end: Date }) => Promise<AiCodeSummary>;
	environmentLedgers: (
		organisationId: string,
		window: { start: Date; end: Date },
		zone: string,
		readLedger: (tenantId: string, window: { start: Date; end: Date }, zone: string) => Promise<FinanceLedger>
	) => Promise<EnvironmentLedgers>;
};

export const liveRepoCostDeps: RepoCostDeps = {
	zone: async (organisationId) => (await import("@/lib/budgets/service")).organisationTimeZone(organisationId),
	spendReport: async (tenantId, window, zone) => (await import("@/lib/platform/collector/spend-report")).getSpendReport(window, tenantId, {}, zone),
	ledger: async (tenantId, window, zone, report) => (await import("@/lib/platform/finance/ledger")).financeLedger(tenantId, window, zone, report ? { report } : {}),
	compute: async (tenantId, window) => (await import("@/lib/platform/compute-cost/read")).readComputeCosts(tenantId, window),
	appRepositories: async (tenantId, window) => {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(tenantId);
		const query = appRepositoriesQuery(scope.table, window);
		const { data, err } = await queryScopedTracesSql(query.sql, scope, tenantId, {
			query_params: query.params,
			clickhouse_settings: { max_execution_time: APP_REPOSITORY_QUERY_SECONDS },
		});
		if (err) throw new Error(typeof err === "string" ? err : "App repositories could not be read.");
		return appRepositoriesFrom(Array.isArray(data) ? (data as Record<string, unknown>[]) : []);
	},
	aiCode: async (tenantId, projectId, window) => {
		const [{ readAiCodeSettings }, { summariseAiCode }] = await Promise.all([import("@/lib/platform/ai-code/settings"), import("@/lib/platform/ai-code/queries")]);
		const settings = await readAiCodeSettings(tenantId, projectId);
		return summariseAiCode(tenantId, { since: window.start, until: window.end }, settings);
	},
	environmentLedgers: async (organisationId, window, zone, readLedger) =>
		(await import("@/lib/platform/finance/chargeback/statement")).readEnvironmentLedgers(organisationId, window, zone, readLedger),
};

/** The window the reads use: edges rounded down to WINDOW_STEP_MS. */
export function roundWindow(window: { start: Date; end: Date }): { start: Date; end: Date } {
	const floor = (d: Date) => new Date(Math.floor(d.getTime() / WINDOW_STEP_MS) * WINDOW_STEP_MS);
	const start = floor(window.start);
	const end = floor(window.end);
	return end.getTime() > start.getTime() ? { start, end } : { start, end: new Date(start.getTime() + WINDOW_STEP_MS) };
}

function soft<T>(what: string, promise: Promise<T>): Promise<T | null> {
	return promise.catch((err) => {
		consoleLog(`Cost by repository: ${what} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return null;
	});
}

export async function readRepoCosts(
	caller: Pick<BudgetCaller, "organisationId" | "projectId" | "databaseConfigId">,
	requested: { start: Date; end: Date },
	viewer: RepoCostViewer,
	now = new Date(),
	deps: RepoCostDeps = liveRepoCostDeps
): Promise<RepoCostReport> {
	const tenant = caller.databaseConfigId;
	const window = roundWindow(requested);
	const key = `${window.start.getTime()}:${window.end.getTime()}`;
	const at = now.getTime();
	const zone = await deps.zone(caller.organisationId);

	// One spend report, shared with the ledger made from it.
	const main = cached(
		`repo-cost:${tenant}:${zone}:${key}`,
		TTL_MS,
		async () => {
			const report = deps.spendReport(tenant, window, zone);
			const [ledger, spend] = await Promise.all([deps.ledger(tenant, window, zone, report), report]);
			return { ledger, spend };
		},
		at,
		STALE_MS
	);

	const [mainParts, compute, appRepositories, aiCode] = await Promise.all([
		soft("ledger", main),
		soft("compute", cached(`repo-cost-compute:${tenant}:${key}`, TTL_MS, () => deps.compute(tenant, window), at, STALE_MS)),
		soft(
			"app repositories",
			cached(`repo-cost-apps:${tenant}:${Math.floor(window.end.getTime() / APP_REPOS_TTL_MS)}`, APP_REPOS_TTL_MS, () => deps.appRepositories(tenant, window), at)
		),
		viewer.canReadAiCode
			? soft("ai code", cached(`repo-cost-ai-code:${tenant}:${caller.projectId}:${key}`, TTL_MS, () => deps.aiCode(tenant, caller.projectId, window), at, STALE_MS))
			: Promise.resolve("no_access" as const),
	]);

	let projects: RepoProjects = { available: false, reason: "no_permission" };
	if (viewer.organisationWide) {
		const own = mainParts?.ledger ?? null;
		const readLedger = async (tenantId: string, w: { start: Date; end: Date }, z: string) =>
			tenantId === tenant && own ? own : deps.ledger(tenantId, w, z);
		const read = await soft(
			"projects",
			cached(`repo-cost-projects:${caller.organisationId}:${zone}:${key}`, PROJECTS_TTL_MS, () => deps.environmentLedgers(caller.organisationId, window, zone, readLedger), at, STALE_MS)
		);
		projects = read ? groupProjects({ ledgers: read.ledgers, skipped: read.skipped.length, currentTenantId: tenant }) : { available: false, reason: "unavailable" };
	}

	const ledger = mainParts?.ledger ?? null;
	const spend = mainParts?.spend ?? null;
	const input: RepoCostInput = {
		window,
		zone,
		currency: ledger?.currency ?? spend?.currency ?? "USD",
		spend: spend
			? {
					rows: spend.output.map((r) => ({ repository: r.repository, withSubscriptions: r.withSubscriptions, withoutSubscriptions: r.withoutSubscriptions })),
					billed: spend.totals.withSubscriptions,
					listPrice: spend.totals.withoutSubscriptions,
				}
			: null,
		ledger: ledger ? { total: ledger.total, estimated: ledger.estimated, applications: ledger.byApplication.map((a) => ({ app: a.key, amount: a.amount })) } : null,
		compute: compute ? { apps: compute.apps.map((a) => ({ app: a.app, cost: a.cost })), total: compute.totals.cost, window: compute.window } : null,
		appRepositories,
		appRepositoryHours: APP_REPOSITORY_HOURS,
		rework:
			aiCode === "no_access"
				? "no_access"
				: aiCode
					? {
							repos: aiCode.repos.map((r) => ({
								repoKey: r.repoKey,
								hours: r.reworkHours ?? 0,
								cost: aiCode.settings.hourlyRate > 0 ? (r.reworkHours ?? 0) * aiCode.settings.hourlyRate : null,
							})),
							hours: aiCode.reworkHours,
							cost: aiCode.reworkCost,
							hourlyRate: aiCode.settings.hourlyRate,
						}
					: null,
		projects,
		now,
	};
	return composeRepoCosts(input);
}
