import type { MetricParams } from "@/lib/platform/common";
import { getSpendReport } from "@/lib/platform/collector/spend-report";
import { directoryByUser } from "@/lib/platform/identity/read";
import { scorecardAiCode, summariseAiCode, type AiCodeSummary } from "@/lib/platform/ai-code/queries";
import { readAiCodeSettings, reworkCost, type AiCodeSettings } from "@/lib/platform/ai-code/settings";
import { cloudSpend, type CloudSpend } from "@/lib/platform/spend/cloud-read";
import { reconcileSpend, type Reconciliation } from "@/lib/platform/spend/reconcile";
import { readAiCost, type AiCostReport } from "@/lib/platform/spend/ai-cost";

// The executive view: what AI costs, whose it is, and what it produced,
// in one place, for the person who signs the bill.
//
// Every figure here already exists on another screen. This one joins them by
// person and by department: the vendor bill attributed through API keys and
// seats, the cloud's AI services, the agent-written code that survived and
// the code somebody had to fix, and what the fixing cost. Nothing is
// invented to fill a gap: a person with a seat but no reporting machine
// shows the seat and nothing else, and the page says so.
//
// The value of AI is not stated as a dollar figure. What is stated is the
// full cost of AI per person and per kept line of agent code, which is the
// number a CFO can defend.

export type ExecutivePerson = {
	userName: string;
	/** SHIELD: the directory's name for them, or "" when the directory has none. */
	displayName: string;
	department: string;
	/** Seats this person holds, prorated to the window. */
	seatCost: number;
	/** Vendor API spend attributed to this person through keys; the estimate when the vendor said nothing. */
	apiSpend: number;
	apiSpendIsEstimate: boolean;
	aiLinesWritten: number;
	aiLinesReworked: number;
	reworkRate: number | null;
	reworkCost: number | null;
	/** Seats + API + rework. */
	costOfAi: number;
	/** Cost of AI over agent lines kept, or null when nothing was kept. */
	costPerKeptLine: number | null;
};

export type ExecutiveDepartment = {
	department: string;
	people: number;
	seatCost: number;
	apiSpend: number;
	aiLinesWritten: number;
	aiLinesReworked: number;
	reworkCost: number | null;
	costOfAi: number;
};

export type ExecutiveSummary = {
	window: { start: string; end: string };
	currency: string;
	settings: AiCodeSettings;
	ai: {
		billedApi: number;
		billedSeats: number;
		/** Shield360's estimate of the API side, for the variance. */
		estimateApi: number;
		variancePct: number | null;
		/** Bedrock, Azure OpenAI, Vertex AI and the like, from the cloud bill. */
		cloudAiServices: number;
		/** Billed API + seats + cloud AI services: the same total as Home and Costs (`readAiCost`). */
		total: number;
		/** Whether `billedApi` is the collector's priced usage because no vendor billing is connected. */
		apiEstimated: boolean;
		vendorsConnected: boolean;
	};
	cloud: { total: number; aiShare: number | null; connected: boolean };
	code: {
		aiLinesWritten: number;
		aiLinesKept: number;
		aiLinesReworked: number;
		reworkRate: number | null;
		reworkHours: number;
		reworkCost: number | null;
		agentFixEvents: number;
		findingsAgent: number;
		findingsHuman: number;
		costPerKeptLine: number | null;
	};
	people: ExecutivePerson[];
	departments: ExecutiveDepartment[];
	repos: AiCodeSummary["repos"];
};

const round = (v: number) => Math.round((Number(v) || 0) * 100) / 100;

export async function executiveSummary(
	tenantId: string,
	projectId: string,
	window: { start: Date; end: Date },
	params: MetricParams
): Promise<ExecutiveSummary> {
	// SHIELD: one spend report for the page. Reconciliation reads the same
	// window's report, and reading it twice was about seventeen ClickHouse
	// queries done again; the AI-code settings are read alongside the rest
	// rather than before them.
	const reportRead = getSpendReport(window, tenantId);
	const settingsRead = readAiCodeSettings(tenantId, projectId);
	const [reconciliation, cloud, code, personCode, report, directory, settings, aiCost] = await Promise.all([
		reconcileSpend(tenantId, window, params, { report: reportRead }),
		cloudSpend(tenantId, window),
		settingsRead.then((settings) => summariseAiCode(tenantId, { since: window.start, until: window.end }, settings)),
		scorecardAiCode(tenantId, { since: window.start, until: window.end }),
		reportRead,
		directoryByUser(tenantId).catch(() => new Map<string, { department: string; displayName: string }>()),
		settingsRead,
		// SHIELD: the total AI cost, as Home and Costs compute it.
		reportRead.then((report) => readAiCost(tenantId, window, report.totals)),
	]);
	return assemble({ reconciliation, cloud, code, personCode, report, directory, settings, window, aiCost });
}

/** The join, separated from the reads so it can be checked without a database. */
export function assemble(input: {
	reconciliation: Reconciliation;
	cloud: CloudSpend;
	code: AiCodeSummary;
	personCode: Awaited<ReturnType<typeof scorecardAiCode>>;
	report: Awaited<ReturnType<typeof getSpendReport>>;
	directory: Map<string, { department: string; displayName: string; upn?: string }>;
	settings: AiCodeSettings;
	window: { start: Date; end: Date };
	aiCost: AiCostReport;
}): ExecutiveSummary {
	const { reconciliation, cloud, code, report, settings, aiCost } = input;

	const people = new Map<string, ExecutivePerson>();
	// SHIELD: a person named by email (an API key's owner) is the directory
	// user with that sign-in name, so their bill joins their row rather than
	// listing them again under "No department".
	const byEmail = new Map<string, string>();
	for (const [userName, entry] of Array.from(input.directory.entries())) {
		const upn = entry.upn;
		if (upn && upn.includes("@")) byEmail.set(upn.toLowerCase(), userName);
	}
	const person = (named: string): ExecutivePerson => {
		const name = named.includes("@") ? byEmail.get(named.toLowerCase()) || named : named;
		const key = name.toLowerCase();
		const existing = people.get(key);
		if (existing) return existing;
		const entry = input.directory.get(key) || input.directory.get(name);
		const row: ExecutivePerson = {
			userName: name,
			displayName: entry?.displayName || "",
			department: entry?.department || "",
			seatCost: 0,
			apiSpend: 0,
			apiSpendIsEstimate: false,
			aiLinesWritten: 0,
			aiLinesReworked: 0,
			reworkRate: null,
			reworkCost: null,
			costOfAi: 0,
			costPerKeptLine: null,
		};
		people.set(key, row);
		return row;
	};

	// Seats, from the spend report's person rows (prorated to the window).
	for (const row of report.byPerson.rows) {
		if (!row.key || row.key === "unknown") continue;
		const p = person(row.key);
		p.seatCost += row.seatCost;
	}
	// API spend: the bill where a key was attributed, the estimate otherwise.
	for (const row of reconciliation.byPerson) {
		const p = person(row.userName);
		if (row.actual > 0) {
			p.apiSpend += row.actual;
		} else if (row.estimate > 0) {
			p.apiSpend += row.estimate;
			p.apiSpendIsEstimate = true;
		}
	}
	// Agent code, per person who wrote it.
	for (const row of input.personCode) {
		if (row.dimension !== "person" || !row.key || row.key === "unknown") continue;
		const p = person(row.key);
		p.aiLinesWritten += row.aiLinesWritten;
		p.aiLinesReworked += row.aiLinesReworked;
	}

	for (const p of Array.from(people.values())) {
		p.reworkRate = p.aiLinesWritten > 0 ? Math.min(1, p.aiLinesReworked / p.aiLinesWritten) : null;
		p.reworkCost = reworkCost(settings, p.aiLinesReworked).cost;
		p.costOfAi = round(p.seatCost + p.apiSpend + (p.reworkCost || 0));
		const kept = p.aiLinesWritten - p.aiLinesReworked;
		p.costPerKeptLine = kept > 0 ? round(p.costOfAi / kept) : null;
		p.seatCost = round(p.seatCost);
		p.apiSpend = round(p.apiSpend);
		if (p.reworkCost !== null) p.reworkCost = round(p.reworkCost);
	}

	const departments = new Map<string, ExecutiveDepartment>();
	for (const p of Array.from(people.values())) {
		const key = p.department || "";
		const d = departments.get(key) || { department: key, people: 0, seatCost: 0, apiSpend: 0, aiLinesWritten: 0, aiLinesReworked: 0, reworkCost: settings.hourlyRate > 0 ? 0 : null, costOfAi: 0 };
		d.people += 1;
		d.seatCost = round(d.seatCost + p.seatCost);
		d.apiSpend = round(d.apiSpend + p.apiSpend);
		d.aiLinesWritten += p.aiLinesWritten;
		d.aiLinesReworked += p.aiLinesReworked;
		if (d.reworkCost !== null) d.reworkCost = round(d.reworkCost + (p.reworkCost || 0));
		d.costOfAi = round(d.costOfAi + p.costOfAi);
		departments.set(key, d);
	}

	// SHIELD: the parts and the total are the shared definition (readAiCost),
	// so this tile and Home's and Costs' headline agree for the same window.
	// Billed vendors plus the estimate for vendors with no connected bill.
	const billedApi = (aiCost.apiBilled ?? 0) + aiCost.estimated;
	const billedSeats = aiCost.subscriptions;
	const cloudAiServices = aiCost.cloudAi ?? 0;
	const aiLinesKept = Math.max(0, code.aiLinesWritten - code.aiLinesReworked);
	const totalAi = aiCost.total;

	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		currency: reconciliation.currency || cloud.currency || "USD",
		settings,
		ai: {
			billedApi: round(billedApi),
			billedSeats: round(billedSeats),
			estimateApi: round(reconciliation.api.estimate),
			variancePct: reconciliation.api.variancePct,
			cloudAiServices: round(cloudAiServices),
			total: totalAi,
			apiEstimated: aiCost.estimated > 0 || aiCost.apiBilled === null,
			vendorsConnected: reconciliation.connected,
		},
		cloud: { total: cloud.total, aiShare: cloud.ai.share, connected: cloud.connected },
		code: {
			aiLinesWritten: code.aiLinesWritten,
			aiLinesKept,
			aiLinesReworked: code.aiLinesReworked,
			reworkRate: code.reworkRate,
			reworkHours: round(code.reworkHours),
			reworkCost: code.reworkCost === null ? null : round(code.reworkCost),
			agentFixEvents: code.agentFixEvents,
			findingsAgent: code.findings.agent,
			findingsHuman: code.findings.human,
			costPerKeptLine: aiLinesKept > 0 ? round((totalAi + (code.reworkCost || 0)) / aiLinesKept) : null,
		},
		people: Array.from(people.values()).sort((a, b) => b.costOfAi - a.costOfAi),
		departments: Array.from(departments.values()).sort((a, b) => b.costOfAi - a.costOfAi),
		repos: code.repos,
	};
}
