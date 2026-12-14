import { getVisibilitySummary, num, Window } from "@/lib/platform/collector/queries";
import { SpendDay, SpendRow } from "@/lib/platform/collector/spend-report";
import { sharedAiCost, sharedSpendReport } from "@/lib/platform/collector/spend-report-shared";
import { listRoster } from "@/lib/platform/collector/roster";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { vendorSpend } from "@/lib/platform/spend/read";

// Home: what AI costs this organisation and who is using it, on one screen.
//
// Nothing here is calculated a second time — it is the Costs report, the
// Visibility roster and the vendors' own invoices, composed into the shape an
// executive reads: what it costs, what it would cost without the plans, who
// accounts for it, and what needs attention. Sensitive-data counts are on the
// Home overview's Compliance card, not here.

export type HomePerson = {
	name: string;
	displayName: string;
	department: string;
	jobTitle: string;
	/** Hours with an AI tool in the foreground. */
	activeHours: number;
	responses: number;
	tokens: number;
	/** What this person costs as things are: their seats plus charged usage. */
	cost: number;
	/** The same usage at list API rates. */
	listValue: number;
	tools: string[];
	models: string[];
	lastSeen: string;
};

export type HomeSummary = {
	spend: {
		/** SHIELD: total AI cost — seats + API + cloud AI services — as Costs and Executive show it. */
		total: number;
		/** What vendors billed for API use, or the collector's priced usage when none is connected. */
		api: number;
		apiEstimated: boolean;
		/** SHIELD: some vendor's bill is connected, so `api` is at least partly billed. */
		apiBilledConnected: boolean;
		/** AI services on the cloud bill; null when no cloud bill is connected. */
		cloudAi: number | null;
		/** Seats plus charged usage: the narrower figure, labelled as such where shown. */
		billed: number;
		withoutSubscriptions: number;
		savings: number;
		seatCost: number;
		unassignedSeatCost: number;
		chargedCost: number;
		responses: number;
		tokens: number;
		unpricedResponses: number;
		perPerson: number;
		/** SHIELD: the people `perPerson` divides by: anyone with spend or usage in the window. */
		peopleCounted: number;
		overTime: SpendDay[];
		granularity: "hour" | "day";
	};
	/** What the vendors actually invoiced, when their connectors are set up. */
	invoiced: { connected: boolean; total: number; currency: string; byProduct: { product: string; source: string; amount: number }[]; idleSeats: number; idleSeatCost: number };
	people: HomePerson[];
	byDepartment: SpendRow[];
	byTool: SpendRow[];
	byModel: SpendRow[];
	activity: {
		people: number;
		previousPeople: number;
		computers: number;
		previousComputers: number;
		responses: number;
		previousResponses: number;
		appHours: number;
		previousAppHours: number;
	};
	/** Shadow AI: tools in use that no tracked subscription covers. */
	shadow: { name: string; people: number; value: number }[];
	attention: { id: string; text: string; href: string }[];
};

const money = (n: number) => Math.round(n * 100) / 100;

export async function getHomeSummary(tenantId: string, window: Window, zone = "UTC"): Promise<HomeSummary> {
	const [report, aiCost, visibility, roster, invoices, policy] = await Promise.all([
		sharedSpendReport(window, tenantId, zone),
		sharedAiCost(window, tenantId, zone),
		getVisibilitySummary(window, tenantId).catch(() => null),
		listRoster(tenantId, window, "person").catch(() => []),
		vendorSpend(tenantId, window).catch(() => null),
		getCollectorPolicy(tenantId).catch(() => null),
	]);

	// Each person's spend, beside what the collector saw them do.
	const spendByPerson = new Map(report.byPerson.rows.map((row) => [row.key, row]));
	const people: HomePerson[] = roster
		.map((r) => {
			const spend = spendByPerson.get(r.name);
			return {
				name: r.name,
				displayName: r.displayName,
				department: r.department,
				jobTitle: r.jobTitle,
				activeHours: Math.round(r.activeHours * 10) / 10,
				responses: r.responses,
				tokens: r.tokens,
				// SHIELD: cost is spend only. The roster's figure is usage at list
				// rates, so it fills the list-rate column, never this one.
				cost: money(spend?.withSubscriptions ?? 0),
				listValue: money(spend?.withoutSubscriptions ?? r.spend ?? 0),
				tools: r.tools,
				models: r.models,
				lastSeen: r.lastSeen,
			};
		})
		.sort((a, b) => b.cost - a.cost || b.responses - a.responses);

	// People who cost something but never reported activity (seat holders the
	// collector has not seen) still belong on the list.
	for (const row of report.byPerson.rows) {
		if (!roster.some((r) => r.name === row.key) && row.withSubscriptions > 0) {
			people.push({
				name: row.key,
				displayName: "",
				department: "",
				jobTitle: "",
				activeHours: 0,
				responses: row.responses,
				tokens: row.tokens,
				cost: money(row.withSubscriptions),
				listValue: money(row.withoutSubscriptions),
				tools: [],
				models: [],
				lastSeen: "",
			});
		}
	}
	people.sort((a, b) => b.cost - a.cost || b.responses - a.responses);

	const idleSeats = (invoices?.seats || []).reduce((n, s) => n + num(s.idle), 0);
	const idleSeatCost = (invoices?.idleSeats || []).reduce((n, s) => n + num(s.monthlyCost), 0);
	const withPeople = people.filter((p) => p.responses > 0 || p.cost > 0).length;

	const attention: HomeSummary["attention"] = [];
	if ((policy?.agentGuard || "off") === "off") {
		attention.push({
			id: "guard-off",
			text: "Coding agents are not checked for sensitive data. Nothing is blocked, and nothing is recorded.",
			href: "/compliance/policies?tab=sensitive-data",
		});
	}
	if (report.totals.unassignedSeatCost > 0) {
		attention.push({
			id: "unassigned-seats",
			text: `${formatMoney(report.totals.unassignedSeatCost)} of seats paid for in this period are assigned to nobody.`,
			href: "/costs?tab=subscriptions",
		});
	}
	if (idleSeats > 0) {
		attention.push({
			id: "idle-seats",
			text: `${idleSeats} ${idleSeats === 1 ? "seat has" : "seats have"} not been used in 30 days${idleSeatCost ? `, costing ${formatMoney(idleSeatCost)} a month` : ""}.`,
			href: "/costs?tab=subscriptions",
		});
	}
	if (report.totals.unpricedResponses > 0) {
		attention.push({
			id: "unpriced",
			text: `${report.totals.unpricedResponses.toLocaleString()} responses ran on models with no price, so their cost is missing here.`,
			href: "/costs?tab=models",
		});
	}
	const shadowTools = (report.shadow?.items || []).filter((item) => item.status === "shadow").length;
	if (shadowTools) {
		attention.push({
			id: "shadow",
			text: `${shadowTools} AI ${shadowTools === 1 ? "tool is" : "tools are"} in use that no tracked subscription covers.`,
			href: "/costs",
		});
	}

	return {
		spend: {
			total: aiCost.total,
			// SHIELD: billed vendors plus the estimate for vendors with no bill connected.
			api: money((aiCost.apiBilled ?? 0) + aiCost.estimated),
			apiEstimated: aiCost.estimated > 0 || aiCost.apiBilled === null,
			apiBilledConnected: aiCost.apiBilled !== null,
			cloudAi: aiCost.cloudAi,
			billed: money(report.totals.billed),
			withoutSubscriptions: money(report.totals.withoutSubscriptions),
			savings: money(report.totals.savings),
			seatCost: money(report.totals.seatCost),
			unassignedSeatCost: money(report.totals.unassignedSeatCost),
			chargedCost: money(report.totals.chargedCost),
			responses: report.totals.responses,
			tokens: report.totals.tokens,
			unpricedResponses: report.totals.unpricedResponses,
			// Seats and API per person using AI; cloud AI services belong to no one person.
			perPerson: withPeople ? money((aiCost.subscriptions + (aiCost.apiBilled ?? 0) + aiCost.estimated) / withPeople) : 0,
			peopleCounted: withPeople,
			overTime: report.overTime,
			granularity: report.granularity,
		},
		invoiced: {
			connected: !!invoices?.connected,
			total: money(invoices?.total || 0),
			currency: invoices?.currency || "USD",
			byProduct: (invoices?.byProduct || []).slice(0, 8).map((p) => ({ product: p.product, source: p.source, amount: money(p.amount) })),
			idleSeats,
			idleSeatCost: money(idleSeatCost),
		},
		people: people.slice(0, 100),
		byDepartment: report.byDepartment.rows.slice(0, 10),
		byTool: report.byTool.rows.slice(0, 10),
		byModel: report.byModel.rows.slice(0, 10),
		activity: {
			people: num(visibility?.developers),
			previousPeople: num(visibility?.previous_developers),
			computers: num(visibility?.machines),
			previousComputers: num(visibility?.previous_machines),
			responses: num(visibility?.responses),
			previousResponses: num(visibility?.previous_responses),
			appHours: Math.round(num(visibility?.app_hours) * 10) / 10,
			previousAppHours: Math.round(num(visibility?.previous_app_hours) * 10) / 10,
		},
		shadow: (report.shadow?.items || [])
			.filter((item) => item.status === "shadow")
			.slice(0, 6)
			.map((item) => ({ name: item.name, people: item.people.length, value: money(item.value) })),
		attention,
	};
}

function formatMoney(value: number): string {
	return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
