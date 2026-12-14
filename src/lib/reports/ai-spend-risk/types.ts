import type { ReportPeriod } from "./period";

// SHIELD: what the AI spend & risk report is built from — aggregates read
// from the pages' own sources (gather.ts), and nothing else. No prompt,
// response, snippet, masked value, account identifier or key hint is ever in
// here: data protection and prompt injection are counts by kind, personal AI
// accounts are counts, and the only names are tools, models, vendors,
// departments, budgets and (in topSpenders) the people the collector reports,
// which the model pseudonymises unless the reader may see them.
//
// A section whose source could not be read is null, and the report says so
// rather than showing zeros.

export type Money = number;

export type SpendLine = { label: string; amount: Money };

export type ReportSpend = {
	total: Money;
	/** The previous period of the same length, or null when it could not be read. */
	previousTotal: Money | null;
	/** The part of the total priced by Shield360 rather than billed. */
	estimated: Money;
	/** Share of the total backed by an invoice, a receipt or a contract price (0..1). */
	billedShare: number;
	parts: { key: "seats" | "charges" | "reported" | "api" | "cloud" | "estimated"; amount: Money; basis: "contract" | "receipt" | "invoice" | "reported" | "estimate" }[];
	byVendor: SpendLine[];
	byTool: (SpendLine & { responses: number })[];
	byModel: (SpendLine & { responses: number })[];
	byTeam: SpendLine[];
	/** Highest first; `key` is the collector's user name, pseudonymised by the model when the reader may not see people. */
	topSpenders: { key: string; department: string; amount: Money; responses: number }[];
	/** People with spend or usage in the period. */
	people: number;
	unpricedResponses: number;
};

export type ReportReconciliation = {
	/** Whether any vendor billing connector (OpenAI, Anthropic and the like) has written costs. */
	connected: boolean;
	api: { actual: Money; estimate: Money; variance: Money; variancePct: number | null };
	byVendor: { label: string; actual: Money; estimate: Money; variance: Money; variancePct: number | null }[];
	reasons: { unseenKeySpend: Money; unseenKeys: number; unkeyedSpend: Money; unpricedResponses: number; untrackedValue: Money; unknownKeys: number };
};

export type ReportSeats = {
	products: { product: string; assigned: number; active30: number; idle: number; unknown: number; monthlyCost: Money }[];
	idleSeats: number;
	/** What the idle seats cost a month. */
	idleMonthlyCost: Money;
	/** Seats bought and held by nobody, in the period. */
	unassignedSeatCost: Money;
};

export type ReportTools = {
	policyEnabled: boolean;
	total: number;
	active: number;
	byType: Record<string, number>;
	notApproved: number;
	unreviewed: number;
	rejectedInUse: number;
	highRisk: number;
	/** Active tools, apps, models and MCP servers not on the approved list (keys and agents are counted, never named). */
	unapproved: { name: string; type: string; vendor: string; status: string; people: number }[];
	/** AI in use in the period that no tracked subscription covers. */
	shadow: { name: string; vendor: string; people: number; value: Money }[];
};

export type ReportAccounts = {
	total: number;
	company: number;
	personal: number;
	otherOrg: number;
	unknown: number;
	riskPeople: number;
	riskMachines: number;
	byTool: { tool: string; personal: number; otherOrg: number }[];
};

export type ReportDataProtection = {
	events: number;
	blocked: number;
	redacted: number;
	warned: number;
	warnedSent: number;
	people: number;
	byKind: { kind: string; events: number; blocked: number }[];
};

export type ReportInjection = {
	events: number;
	blocked: number;
	warned: number;
	unenforced: number;
	byCategory: { category: string; events: number; blocked: number }[];
};

export type ReportBudget = {
	name: string;
	scopeType: string;
	period: string;
	amount: Money;
	spent: Money | null;
	forecast: Money | null;
	status: string;
};

export type ReportCoverage = {
	machines: { enrolled: number; reporting: number };
	browsers: { enrolled: number; reporting: number };
	proxies: { enrolled: number; reporting: number };
	/** Collectors that checked in for days and sent no data. */
	silent: number;
	/** Enrolled devices not seen for the last 7 days of the period. */
	stale: number;
	/** Whether coding agents are checked for sensitive data; null when the policy could not be read. */
	guardOn: boolean | null;
};

export type AiSpendRiskData = {
	organisationName: string;
	environmentName: string;
	period: ReportPeriod;
	generatedAt: Date;
	currency: string;
	spend: ReportSpend | null;
	reconciliation: ReportReconciliation | null;
	seats: ReportSeats | null;
	tools: ReportTools | null;
	accounts: ReportAccounts | null;
	dataProtection: ReportDataProtection | null;
	injection: ReportInjection | null;
	budgets: ReportBudget[] | null;
	coverage: ReportCoverage | null;
	/** The AI analyst's latest weekly briefing in the period, only when the analyst wrote it (not the template), already pseudonymised for the reader. */
	narrative: { text: string; writtenAt: string } | null;
};
