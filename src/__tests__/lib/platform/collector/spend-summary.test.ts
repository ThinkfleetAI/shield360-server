/**
 * @jest-environment node
 *
 * The lighter spend read the budget forecast uses must say exactly what the
 * full Costs report says for the figures it returns: totals and the series
 * over time, for the project and for a person, on daily and hourly windows,
 * with seats (held, idle and unassigned), metered, covered and untracked
 * usage and an unpriced model. Then the project forecast built from it must
 * equal the one built from full reports, while reading only the usage it needs.
 */
import type { UsageRow } from "@/lib/platform/collector/cost";

type Usage = {
	at: string;
	tool: string;
	model: string;
	user: string;
	auth: string;
	plan: string;
	input: number;
	output: number;
	cacheRead?: number;
	host?: string;
};

const USAGE: Usage[] = [];
const people = ["ana", "Ben", "chloe", ""];
const models = ["claude-sonnet-4-5", "gpt-5", "mystery-model-9"];
for (let day = 0; day < 40; day++) {
	const date = new Date(Date.UTC(2026, 7, 10 + day, 9 + (day % 13), 15));
	people.forEach((user, i) => {
		if ((day + i) % 5 === 0) return;
		const model = models[(day + i) % models.length];
		const tool = model.startsWith("gpt") ? "codex" : "claude-code";
		const auth = i === 0 ? "oauth" : i === 2 && day % 2 ? "subscription" : "api_key";
		USAGE.push({
			at: new Date(date.getTime() + i * 3_600_000).toISOString(),
			tool,
			model,
			user,
			auth,
			plan: auth === "api_key" ? "" : "max",
			input: 1_000 * (day + 1) * (i + 1),
			output: 300 * (day + 3),
			cacheRead: day % 3 ? 5_000 : 0,
			host: `host-${i}`,
		});
	});
}

/** Stands in for ClickHouse: groups the fixture as loadUsageGroups's SQL would. */
function groups(window: { start: Date; end: Date }, label: string | null, where: string, zone: string): UsageRow[] {
	const userMatch = /user_name = '([^']*)'/.exec(where);
	const hourly = /INTERVAL 1 hour/.test(label ?? "");
	const rows = USAGE.filter((u) => {
		const t = new Date(u.at).getTime();
		return t >= Math.floor(window.start.getTime() / 1000) * 1000 && t <= window.end.getTime() && (!userMatch || u.user === userMatch[1]);
	});
	const byKey = new Map<string, Record<string, any>>();
	for (const u of rows) {
		let key = "";
		if (label && label.includes("toStartOfInterval")) {
			const parts = new Intl.DateTimeFormat("en-CA", {
				timeZone: zone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				hourCycle: "h23",
			}).formatToParts(new Date(u.at));
			const get = (type: string) => parts.find((p) => p.type === type)!.value;
			key = `${get("year")}-${get("month")}-${get("day")}${hourly ? ` ${get("hour")}:00` : ""}`;
		} else if (label === "user_name") key = u.user;
		else if (label === "host_name") key = u.host ?? "";
		else if (label === "model") key = u.model;
		else if (label === "tool") key = u.tool;
		else if (label) key = "";
		const id = [key, u.tool, u.model, u.user, u.auth, u.plan].join("|");
		const row = byKey.get(id) ?? {
			label: key,
			tool: u.tool,
			model: u.model,
			user_name: u.user,
			auth_type: u.auth,
			plan: u.plan,
			overage_enabled: 0,
			responses: 0,
			input_tokens: 0,
			output_tokens: 0,
			cache_read_tokens: 0,
			cache_write_tokens: 0,
			first_seen: u.at,
			last_seen: u.at,
		};
		row.responses += 1;
		row.input_tokens += u.input;
		row.output_tokens += u.output;
		row.cache_read_tokens += u.cacheRead ?? 0;
		byKey.set(id, row);
	}
	return Array.from(byKey.values()) as UsageRow[];
}

/**
 * SHIELD: stands in for ClickHouse reading the usage table once (loadUsageCube):
 * the fixture grouped by the bucket, host, project and repository and the
 * priceable unit. The full report folds these rows into its breakdowns, so
 * every assertion below that it agrees with the lighter read (which still
 * reads loadUsageGroups) also holds the fold exact.
 */
function cube(window: { start: Date; end: Date }, bucketLabel: string, where: string, zone: string) {
	const byKey = new Map<string, Record<string, any>>();
	for (const timeRow of groups(window, bucketLabel, where, zone)) {
		// groups() already folds by bucket and the priceable unit; split each back by host so the cube is finer than any breakdown.
		const rows = USAGE.filter((u) => {
			const t = new Date(u.at).getTime();
			return t >= Math.floor(window.start.getTime() / 1000) * 1000 && t <= window.end.getTime() && u.tool === timeRow.tool && u.model === timeRow.model && u.user === timeRow.user_name && u.auth === timeRow.auth_type && u.plan === timeRow.plan;
		});
		for (const u of rows) {
			const bucketOf = groups({ start: new Date(u.at), end: new Date(u.at) }, bucketLabel, "", zone)[0]?.label;
			if (bucketOf !== timeRow.label) continue;
			const id = [timeRow.label, u.host ?? "", u.tool, u.model, u.user, u.auth, u.plan].join("|");
			const row = byKey.get(id) ?? {
				bucket: timeRow.label,
				host_name: u.host ?? "",
				project: "",
				repository: "",
				tool: u.tool,
				model: u.model,
				user_name: u.user,
				auth_type: u.auth,
				plan: u.plan,
				overage_enabled: 0,
				responses: 0,
				input_tokens: 0,
				output_tokens: 0,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
				first_seen: u.at,
				last_seen: u.at,
			};
			row.responses += 1;
			row.input_tokens += u.input;
			row.output_tokens += u.output;
			row.cache_read_tokens += u.cacheRead ?? 0;
			if (u.at < row.first_seen) row.first_seen = u.at;
			if (u.at > row.last_seen) row.last_seen = u.at;
			byKey.set(id, row);
		}
	}
	return Array.from(byKey.values());
}

const reads: string[] = [];
const zoneOfLabel = (label: string | null | undefined) => /'([A-Za-z_/]+)'\)/.exec(label ?? "")?.[1] ?? "UTC";

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/collector/cost", () => {
	const actual = jest.requireActual("@/lib/platform/collector/cost");
	return {
		...actual,
		loadUsageGroups: jest.fn(async (window: any, _tenant: string, label: string | null | undefined, where = "") => {
			reads.push(`usage:${label ?? "overall"}`);
			return groups(window, label ?? null, where, zoneOfLabel(label));
		}),
		loadUsageCube: jest.fn(async (window: any, _tenant: string, bucketLabel: string, where = "") => {
			reads.push("usage:cube");
			return cube(window, bucketLabel, where, zoneOfLabel(bucketLabel));
		}),
		// Extra usage billed to the plan in the window: counted unscoped, never for a person.
		loadChargeItems: jest.fn(async () => {
			reads.push("charges");
			return {
				items: [{ id: "c1", source: "receipt", subscriptionId: "s1", subscriptionName: "Claude Max", userName: "", amount: 42.5, currency: "USD", at: new Date(), kind: "extra_usage", label: "", detail: "", sourceText: "" }],
				reconciliations: [],
				reportedMonths: [],
				excluded: [],
			};
		}),
		loadSubscriptions: jest.fn(async () => {
			reads.push("subscriptions");
			return [
				{
					id: "s1",
					name: "Claude Max",
					vendor: "anthropic",
					plan: "max",
					currency: "USD",
					seatCostMonthly: 100,
					seatsPurchased: 5,
					matchTools: [],
					matchPlans: [],
					// "dora" holds a seat and uses nothing; two seats are unassigned.
					seatUsers: new Set(["ana", "dora", "ben"]),
				},
			];
		}),
	};
});
jest.mock("@/lib/platform/collector/pricing", () => {
	const actual = jest.requireActual("@/lib/platform/collector/pricing");
	return {
		...actual,
		loadModelPrices: jest.fn(async () => {
			reads.push("prices");
			return [
				{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
				{ modelId: "gpt-5", provider: "openai", input: 1.25, output: 10, cacheRead: 0.125, cacheWrite: 0 },
			];
		}),
	};
});
jest.mock("@/lib/platform/collector/queries", () => {
	const actual = jest.requireActual("@/lib/platform/collector/queries");
	return {
		...actual,
		readCollector: jest.fn(async () => {
			reads.push("collector");
			return [];
		}),
	};
});
jest.mock("@/lib/platform/collector/shadow-ai", () => ({
	getShadowAI: jest.fn(async () => {
		reads.push("shadow");
		return { tools: [], totals: {} };
	}),
}));
jest.mock("@/lib/platform/analyst/classify/overrides", () => ({ catalogOverridesOrEmpty: jest.fn(async () => []) }));
jest.mock("@/lib/platform/identity/read", () => ({ departmentsByUser: jest.fn(async () => new Map([["ana", "Platform"]])) }));

import { getSpendReport, getSpendSummary } from "@/lib/platform/collector/spend-report";
import { SpendReader, liveSpendSources, measureProject, type SpendSources } from "@/lib/budgets/measure";

const NOW = new Date("2026-09-16T13:30:00Z");
const windows = {
	monthToDate: { start: new Date("2026-08-31T22:00:00Z"), end: NOW },
	trailing: { start: new Date("2026-08-18T22:00:00Z"), end: NOW },
	twoDays: { start: new Date("2026-09-14T13:30:00Z"), end: NOW },
};

describe("getSpendSummary", () => {
	beforeEach(() => {
		reads.length = 0;
	});

	for (const [name, window] of Object.entries(windows)) {
		for (const scope of [{}, { userName: "ana" }, { userName: "chloe" }]) {
			for (const zone of ["UTC", "Europe/Berlin"]) {
				it(`matches the full report's totals and series (${name}, ${scope.userName ?? "project"}, ${zone})`, async () => {
					const [full, light] = await Promise.all([
						getSpendReport(window, "tenant-1", scope, zone),
						getSpendSummary(window, "tenant-1", scope, zone),
					]);
					expect(full.overTime.length).toBeGreaterThan(0);
					expect(light.totals).toEqual(full.totals);
					expect(light.overTime).toEqual(full.overTime);
					expect(light.granularity).toBe(full.granularity);
				});
			}
		}
	}

	it("covers seats, covered, untracked and unpriced usage in the fixture", async () => {
		const full = await getSpendReport(windows.trailing, "tenant-1", {}, "UTC");
		expect(full.totals.seatCost).toBeGreaterThan(0);
		expect(full.totals.unassignedSeatCost).toBeGreaterThan(0);
		expect(full.totals.chargeCost).toBe(42.5);
		expect(full.totals.chargedCost).toBeGreaterThan(0);
		expect(full.totals.coveredValue).toBeGreaterThan(0);
		expect(full.totals.untrackedValue).toBeGreaterThan(0);
		expect(full.totals.unpricedResponses).toBeGreaterThan(0);
	});

	// A plan-covered model with no price leaves billed spend right but the
	// "At API prices" figure short: it is listed and counted there, flagged as
	// not affecting the bill, and never counted as $0 silently.
	it("lists plan-covered unpriced usage for the API-price view without counting it as billed", async () => {
		const full = await getSpendReport(windows.trailing, "tenant-1", {}, "UTC");
		const mystery = full.unpriced.find((u) => u.model === "mystery-model-9");
		expect(mystery?.affectsBill).toBe(true);
		expect(full.totals.unpricedApiResponses).toBeGreaterThan(full.totals.unpricedResponses);

		const ana = await getSpendReport(windows.trailing, "tenant-1", { userName: "ana" }, "UTC");
		// ana is on a covered plan: her unpriced usage changes nothing billed.
		expect(ana.totals.unpricedResponses).toBe(0);
		expect(ana.totals.unpricedApiResponses).toBeGreaterThan(0);
		expect(ana.unpriced.map((u) => [u.model, u.affectsBill])).toEqual([["mystery-model-9", false]]);
		expect(ana.recommendations.find((r) => r.id === "add-model-prices")?.severity).toBe("info");
	});

	it("reads prices, subscriptions, their charges and two usage groupings only", async () => {
		await getSpendSummary(windows.trailing, "tenant-1", {}, "UTC");
		expect(reads.sort()).toEqual([
			"charges",
			"prices",
			"subscriptions",
			"usage:formatDateTime(toStartOfInterval(timestamp, INTERVAL 1 day, 'UTC'), '%Y-%m-%d', 'UTC')",
			"usage:overall",
		]);
	});
});

describe("project forecast on the lighter read", () => {
	beforeEach(() => {
		reads.length = 0;
	});

	it("gives the same forecast as full reports, from far fewer reads", async () => {
		const fullOnly: SpendSources = { report: liveSpendSources.report, keySpend: liveSpendSources.keySpend };
		const viaReports = await measureProject(new SpendReader(fullOnly, "tenant-1", "Europe/Berlin"), NOW);
		const fullReads = reads.length;
		reads.length = 0;
		const viaSummary = await measureProject(new SpendReader(liveSpendSources, "tenant-1", "Europe/Berlin"), NOW);
		expect(viaSummary).toEqual(viaReports);
		expect(viaSummary.charged.spent).toBeGreaterThan(0);
		expect(viaSummary.total.spent).toBeGreaterThan(viaSummary.charged.spent);
		expect(reads).not.toContain("shadow");
		expect(reads).not.toContain("collector");
		expect(reads.length).toBe(10);
		// SHIELD: the full report reads the usage table once for all its breakdowns (loadUsageCube), so it no longer reads twice as much; the lighter read still reads less.
		expect(fullReads).toBeGreaterThan(reads.length);
	});

	it("reuses a full report already read for the window", async () => {
		const reader = new SpendReader(liveSpendSources, "tenant-1", "UTC");
		const report = await reader.report(windows.trailing);
		reads.length = 0;
		await expect(reader.summary(windows.trailing)).resolves.toBe(report);
		expect(reads).toEqual([]);
	});
});
