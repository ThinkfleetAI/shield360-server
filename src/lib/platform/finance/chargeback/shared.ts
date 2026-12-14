// SHIELD: chargeback — types the Chargeback screen shares with the server.
// Nothing here reaches a database, the network or a secret.
//
// Cost centres own departments (and teams, which are the directory's
// departments by another name), projects and vendor API keys. Each month's
// statement splits the cost ledger's total — the same figure Finance, Home and
// Costs show — between them, with shared cost split by the organisation's
// allocation rules and whatever cannot be placed shown as unallocated, so the
// statement always adds back up to the ledger.

export const COST_CENTRE_KINDS = ["department", "team", "project", "api_key"] as const;
export type CostCentreKind = (typeof COST_CENTRE_KINDS)[number];
export const isCostCentreKind = (v: unknown): v is CostCentreKind => typeof v === "string" && (COST_CENTRE_KINDS as readonly string[]).includes(v);

export const ALLOCATION_METHODS = ["even", "usage", "fixed"] as const;
export type AllocationMethod = (typeof ALLOCATION_METHODS)[number];
export const isAllocationMethod = (v: unknown): v is AllocationMethod => typeof v === "string" && (ALLOCATION_METHODS as readonly string[]).includes(v);

export const CHARGEBACK_MODES = ["showback", "chargeback"] as const;
export type ChargebackMode = (typeof CHARGEBACK_MODES)[number];
export const isChargebackMode = (v: unknown): v is ChargebackMode => typeof v === "string" && (CHARGEBACK_MODES as readonly string[]).includes(v);

export type CostCentreMappingView = { id: string; kind: CostCentreKind; value: string; label: string };

export type CostCentreView = {
	id: string;
	name: string;
	code: string;
	ownerUserId: string | null;
	ownerEmail: string | null;
	mappings: CostCentreMappingView[];
};

export type AllocationTarget = { costCentreId: string; percent: number | null };

export type AllocationRuleView = {
	id: string;
	name: string;
	projectId: string | null;
	projectName: string | null;
	method: AllocationMethod;
	targets: AllocationTarget[];
	enabled: boolean;
};

export type ChargebackConfig = {
	canManage: boolean;
	mode: ChargebackMode;
	costCentres: CostCentreView[];
	rules: AllocationRuleView[];
	projects: { id: string; name: string }[];
	members: { id: string; email: string }[];
};

/** Where a statement line's amount came from in the ledger. */
export type LineSource = "department" | "api_key" | "shared" | "adjustment";

export type StatementLine = {
	/** null: unallocated. */
	costCentreId: string | null;
	tenantId: string;
	projectId: string | null;
	projectName: string;
	environment: string;
	source: LineSource;
	/** The department, key id, or "shared". */
	key: string;
	label: string;
	amount: number;
	/** The part of `amount` that is Shield360's estimate (pro rata to the ledger's estimated part). */
	estimated: number;
	/** How the line was placed, in words: the ledger row, the mapping or rule, the split. */
	how: string;
	ruleId: string | null;
};

export type CostCentreStatement = {
	id: string;
	name: string;
	code: string;
	amount: number;
	estimated: number;
	/** amount − estimated: what bills, receipts and contracts back. In chargeback mode, what is charged. */
	billed: number;
	lines: StatementLine[];
};

export type StatementLedger = {
	tenantId: string;
	projectId: string | null;
	projectName: string;
	environment: string;
	total: number;
	estimated: number;
	billedShare: number;
	unattributed: number;
	lastBillDay: string | null;
	/** The ledger's own checks all passed. */
	checksOk: boolean;
};

export type ChargebackStatement = {
	month: string;
	window: { start: string; end: string; zone: string };
	/** The month is not over: figures to date. */
	monthToDate: boolean;
	mode: ChargebackMode;
	currency: string;
	otherCurrencies: string[];
	/** The ledger totals added up: the figure everything reconciles to. */
	total: number;
	estimated: number;
	allocated: number;
	unallocated: number;
	costCentres: CostCentreStatement[];
	unallocatedLines: StatementLine[];
	ledgers: StatementLedger[];
	/** Environments whose ledger could not be read; their spend is in no figure here. */
	skipped: { tenantId: string; projectName: string; environment: string; reason: string }[];
	notes: string[];
	checks: { reconciles: boolean; ledgersReconcile: boolean };
	generatedAt: string;
};

export type MappingImportResult = {
	dryRun: boolean;
	applied: number;
	createdCostCentres: number;
	moved: number;
	errors: { line: number; message: string }[];
};
