// SHIELD: business command centers — the shapes the Finance and Compliance &
// Risk command centers share with their screens. Nothing here reaches a
// database, the network or a secret, so it is safe in the browser.
//
// Every money figure carries how it was arrived at (`basis`) and over which
// window, so a screen can label it: billed (an invoice, a receipt, a contract
// price), estimated (priced by Shield360), or a forecast.

export type MoneyBasis = "billed" | "estimated" | "mixed" | "forecast";

/** A figure with what a reader needs to trust it. */
export type LabeledMoney = {
	amount: number;
	basis: MoneyBasis;
	/** ISO instants the figure covers. */
	window: { start: string; end: string };
};

export type AttentionSeverity = "high" | "medium" | "low";

/** How much a thing changed on the window before; null when it spent nothing before. */
export type Trend = { previous: number; change: number | null };

// ---------------------------------------------------------------- finance

export type FinanceSpikeDimension = "app" | "model" | "tool" | "team" | "person";

export type FinanceSpike = {
	/** `<dimension>:<name>`, stable across reads; what "mark expected" records. */
	key: string;
	dimension: FinanceSpikeDimension;
	name: string;
	current: number;
	previous: number;
	/** current / previous; null for spend that is new this window. */
	ratio: number | null;
};

export type FinanceUnowned = {
	/** department | api_key: a cost centre mapping kind. */
	kind: "department" | "api_key";
	value: string;
	label: string;
	amount: number;
};

export type FinanceBudgetRow = {
	id: string;
	name: string;
	scopeLabel: string;
	amount: number;
	spent: number;
	forecast: number | null;
	percent: number;
	status: "on_track" | "at_risk" | "over" | "no_data";
	/** charged: usage only; total: seats and usage. */
	basis: "charged" | "total";
	thresholds: number[];
	/** A block rule at or under 100%: a spending cap that is enforced. */
	capped: boolean;
	/** The budget's enforcement rules as stored, so a cap can be set or lifted without losing the others. */
	rules: { atPercent: number; action: "warn" | "throttle" | "block"; requestsPerMinute?: number }[];
	ownerEmail: string | null;
};

export type FinanceDriver = { key: string; label: string; amount: number; trend: Trend | null; daily?: number[]; basis: MoneyBasis };

export type FinanceProjectRow = { projectId: string | null; projectName: string; environments: number; total: number; estimated: number; trend: Trend | null; current: boolean };

export type FinanceCommandCenter = {
	generatedAt: string;
	currency: string;
	zone: string;
	period: { key: string; start: string; end: string; monthEnd: string; daysElapsed: number; daysInMonth: number };
	/** The window before, of the same length, that changes are measured against. */
	previousWindow: { start: string; end: string };

	// 3. What is AI costing us? — the cost ledger, month so far.
	ai: {
		total: LabeledMoney;
		billed: number;
		estimated: number;
		billedShare: number;
		previousTotal: number | null;
		/** The ledger's parts add up to its total. */
		reconciles: boolean;
		vendors: FinanceDriver[];
	};
	/** Month-end estimate: the ledger so far plus the expected rest of the month at the current pace. Null without history. */
	forecast: (LabeledMoney & { low: number; high: number }) | null;
	/** The project's own monthly budget, as that budget measures it. */
	budget: FinanceBudgetRow | null;

	// 1. What is cloud costing me?
	cloud: {
		connected: boolean;
		total: LabeledMoney | null;
		ai: number;
		infrastructure: number;
		providers: { key: string; label: string; amount: number }[];
		services: { key: string; label: string; amount: number; ai: boolean }[];
		daily: number[];
	};

	// 2. How expensive is our code?
	code: {
		available: boolean;
		window: { start: string; end: string };
		/** Model calls made by the apps' code, priced by Shield360. */
		modelCalls: number;
		/** What the servers running the apps cost (Kubernetes or hosts), at their rates. */
		compute: number | null;
		computeMonthly: number | null;
		/** Waste found in the code, a monthly range. */
		savings: { low: number; high: number };
		findings: number;
		services: FinanceDriver[];
	};

	// 4. How much is it costing per project?
	projects: { available: boolean; reason: "no_permission" | "unavailable" | null; rows: FinanceProjectRow[]; total: number; skipped: number };

	attention: {
		budgets: FinanceBudgetRow[];
		spikes: FinanceSpike[];
		/** How many spikes were marked expected this month. */
		expected: number;
		unowned: FinanceUnowned[];
		unownedTotal: number;
		unassignedSeats: number;
		unapprovedTools: { name: string; vendor: string; people: number; value: number }[];
	};
	drivers: { apps: FinanceDriver[]; models: FinanceDriver[]; teams: FinanceDriver[] };
	costCentres: { id: string; name: string; code: string }[];
	budgets: { total: number; atRisk: number; over: number };
	setup: { spend: boolean; budget: boolean; cloud: boolean; costCentres: boolean; apps: boolean };
	can: { manageBudgets: boolean; manageCosts: boolean; markExpected: boolean; export: boolean };
	/** Parts that could not be read; the rest is still shown. */
	unavailable: string[];
};

// ---------------------------------------------------------------- compliance

export type FrameworkReadiness = {
	id: string;
	name: string;
	/** Met over applicable controls, 0..1; null when nothing was recorded. */
	readiness: number | null;
	met: number;
	gap: number;
	noEvidence: number;
	notApplicable: number;
	day: string | null;
};

export type ComplianceAppItem = {
	key: string;
	name: string;
	type: string;
	vendor: string;
	status: string;
	people: number;
	isNew: boolean;
};

export type ComplianceFindingItem = { id: string; title: string; severity: string; owner: string; dueDate: string; overdue: boolean; framework: string; status: string };

export type ComplianceAuditItem = { id: string; title: string; framework: string; frameworkName: string; plannedDate: string; status: string; gaps: number; gapControls: string[] };

export type ComplianceHoldItem = { id: string; name: string; reference: string | null; createdAt: string; custodians: number };

export type ComplianceCommandCenter = {
	generatedAt: string;
	window: { start: string; end: string };
	frameworks: FrameworkReadiness[];
	posture: { highRisks: number | null; activeHolds: number; auditsDue: number; overdueFindings: number };

	// 1. Who is using AI?
	usage: {
		people: number;
		tools: number;
		agents: number;
		apps: number;
		models: number;
		mcpServers: number;
		top: { key: string; name: string; type: string; people: number }[];
	} | null;

	// 2. Is it doing what we want it to do?
	behavior: {
		dataBlocked: number;
		dataRedacted: number;
		dataWarned: number;
		injectionBlocked: number;
		policyViolations: number;
		agentDenied7d: number | null;
		blueprintDrift: number | null;
	} | null;

	// 3. Is it gaining more access than it should?
	access: {
		agents: number;
		overPrivileged: number;
		ownerless: number;
		reviewOverdue: number;
		pendingElevations: number;
		newConnectors: ComplianceAppItem[];
	} | null;

	// 4. Are we using the proper accounts?
	accounts: {
		total: number;
		company: number;
		personal: number;
		otherOrg: number;
		unknown: number;
		riskPeople: number;
		tools: { tool: string; personal: number; otherOrg: number }[];
	} | null;

	attention: {
		apps: ComplianceAppItem[];
		findings: ComplianceFindingItem[];
		reviewDue: number;
		audits: ComplianceAuditItem[];
		risks: { id: string; title: string; level: string; owner: string }[];
		pendingRequests: number;
	};
	holds: ComplianceHoldItem[] | null;
	setup: { inventory: boolean; frameworks: boolean; findings: boolean; audits: boolean };
	can: { decideApps: boolean; manageFindings: boolean; placeHold: boolean; releaseHold: boolean; exportEvidence: boolean; readOnly: boolean };
	unavailable: string[];
};
