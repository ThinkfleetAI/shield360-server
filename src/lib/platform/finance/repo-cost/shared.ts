// SHIELD: cost by repository — the report Costs → Repositories shows. Types
// only, so the page can import them.
//
// Every figure says what it is:
//   billed       on an invoice, a receipt or a contract price
//   list_price   usage at the vendor's list API rates: context, never spend
//   estimated    priced or shared out by Shield360
// Rework is engineering time at the loaded hourly rate: an estimated time
// value, shown beside the spend and never added into it.

export type RepoCostBasis = "billed" | "list_price" | "estimated";

export type RepoCostRow = {
	/** repositoryKey(); "" for the Unattributed row. */
	key: string;
	label: string;
	unattributed: boolean;
	/** AI tool and coding-agent spend in the repository: seat share plus metered usage (spend report). Estimated. */
	codingAgents: number;
	/** The same usage at list API rates, plans ignored. Context only. */
	codingAgentsListPrice: number;
	/** Model usage of the apps built from the repository (the ledger's application usage). Estimated. */
	runtime: number;
	/** Compute those apps were charged (Costs → Compute). Estimated. */
	compute: number;
	/** codingAgents + runtime + compute. Estimated. */
	total: number;
	/** Engineering hours spent fixing agent-written lines, and their value; null when not readable here. Never in `total`. */
	rework: { hours: number; cost: number | null } | null;
	/** The apps whose spans named this repository. */
	apps: string[];
};

export type SourceState = "available" | "unavailable" | "no_access";

export type RepoProjectEnvironment = {
	tenantId: string;
	environment: string;
	total: number;
	estimated: number;
	current: boolean;
};

export type RepoProjectRow = {
	projectId: string | null;
	projectName: string;
	total: number;
	estimated: number;
	environments: RepoProjectEnvironment[];
};

export type RepoProjects =
	| { available: true; rows: RepoProjectRow[]; total: number; skipped: number }
	| { available: false; reason: "no_permission" | "unavailable" };

export type RepoCostReport = {
	window: { start: string; end: string; zone: string };
	currency: string;
	rows: RepoCostRow[];
	totals: {
		codingAgents: number;
		codingAgentsListPrice: number;
		runtime: number;
		compute: number;
		total: number;
		reworkHours: number;
		reworkCost: number | null;
	};
	sources: {
		codingAgents: SourceState;
		runtime: SourceState;
		compute: SourceState;
		rework: SourceState;
		/** Which repository each app is built from, read from its recent spans. */
		appRepositories: SourceState;
	};
	/** The window compute is read over: Costs → Compute reads at most its last seven days. */
	computeWindow: { start: string; end: string } | null;
	/** How far back the spans are read for an app's repository. */
	appRepositoryHours: number;
	/** No hourly rate set for AI code: rework shows hours only. */
	reworkNeedsRate: boolean;
	/**
	 * Each column's total against the figure it splits, so the table can be
	 * checked: coding agents against the spend report's billed total, runtime
	 * against the ledger's application usage, compute against Costs → Compute.
	 */
	reconcile: {
		ledgerTotal: number | null;
		ledgerEstimated: number | null;
		spendReportBilled: number | null;
		applicationUsage: number | null;
		computeTotal: number | null;
		checks: { codingAgents: boolean; runtime: boolean; compute: boolean };
	};
	projects: RepoProjects;
	generatedAt: string;
};
