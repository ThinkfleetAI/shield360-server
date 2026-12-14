/**
 * @jest-environment node
 *
 * SHIELD: cost by repository — the repository key, the composition (every
 * column adds back up to the figure it splits, rework is never in the total),
 * the per-project grouping, the bounded app-repository read and the reads'
 * caching and fallbacks.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { repositoryKey, repositoryLabel } from "@/lib/platform/finance/repo-cost/repository";
import { composeRepoCosts, type RepoCostInput } from "@/lib/platform/finance/repo-cost/compose";
import { groupProjects } from "@/lib/platform/finance/repo-cost/projects";
import { APP_REPOSITORY_HOURS, appRepositoriesFrom, appRepositoriesQuery } from "@/lib/platform/finance/repo-cost/app-repositories";
import { readRepoCosts, roundWindow, type RepoCostDeps } from "@/lib/platform/finance/repo-cost/read";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";

describe("repositoryKey", () => {
	it.each([
		["https://github.com/Acme/Shop.git", "github.com/acme/shop"],
		["git@github.com:acme/shop.git", "github.com/acme/shop"],
		["https://github.com/acme/shop/", "github.com/acme/shop"],
		["ssh://git@gitlab.example.com:22/Team/App.git", "gitlab.example.com/team/app"],
		["git@gitlab.example.com:team/app.git", "gitlab.example.com/team/app"],
		["https://user:secret@bitbucket.org/Team/App/?x=1", "bitbucket.org/team/app"],
		["HTTPS://GitLab.example.com/Team/App//", "gitlab.example.com/team/app"],
	])("%s -> %s", (input, key) => {
		expect(repositoryKey(input)).toBe(key);
	});

	it("is empty for nothing or a bare name", () => {
		expect(repositoryKey("")).toBe("");
		expect(repositoryKey(undefined)).toBe("");
		expect(repositoryKey("shop")).toBe("");
	});

	it("labels by owner/repo", () => {
		expect(repositoryLabel("github.com/acme/shop")).toBe("acme/shop");
	});
});

const base = (over: Partial<RepoCostInput> = {}): RepoCostInput => ({
	window: { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-08T00:00:00Z") },
	zone: "UTC",
	currency: "USD",
	spend: {
		rows: [
			{ repository: "https://github.com/acme/shop.git", withSubscriptions: 30, withoutSubscriptions: 80 },
			{ repository: "git@github.com:Acme/shop", withSubscriptions: 10, withoutSubscriptions: 20 },
			{ repository: "https://github.com/acme/api", withSubscriptions: 5, withoutSubscriptions: 5 },
		],
		billed: 100,
		listPrice: 150,
	},
	ledger: { total: 400, estimated: 120, applications: [{ app: "shop-web", amount: 12 }, { app: "batch", amount: 8 }] },
	compute: { apps: [{ app: "shop-web", cost: 50 }, { app: "other", cost: 7 }], total: 70, window: { start: "2026-11-01T00:00:00.000Z", end: "2026-11-08T00:00:00.000Z" } },
	appRepositories: new Map([["shop-web", "https://github.com/acme/shop"]]),
	appRepositoryHours: 3,
	rework: { repos: [{ repoKey: "github.com/acme/shop", hours: 4, cost: 400 }], hours: 5, cost: 500, hourlyRate: 100 },
	projects: { available: false, reason: "no_permission" },
	now: new Date("2026-11-08T00:00:00Z"),
	...over,
});

describe("composeRepoCosts", () => {
	it("merges spellings of one repository and attributes apps through their spans' repository", () => {
		const report = composeRepoCosts(base());
		const shop = report.rows.find((r) => r.key === "github.com/acme/shop")!;
		expect(shop.codingAgents).toBe(40);
		expect(shop.codingAgentsListPrice).toBe(100);
		expect(shop.runtime).toBe(12);
		expect(shop.compute).toBe(50);
		expect(shop.total).toBe(102);
		expect(shop.apps).toEqual(["shop-web"]);
		expect(shop.rework).toEqual({ hours: 4, cost: 400 });
	});

	it("puts the rest on Unattributed so each column adds up to its source", () => {
		const report = composeRepoCosts(base());
		const rest = report.rows[report.rows.length - 1];
		expect(rest.unattributed).toBe(true);
		expect(rest.codingAgents).toBe(55);
		expect(rest.runtime).toBe(8);
		expect(rest.compute).toBe(20);
		expect(report.totals.codingAgents).toBe(100);
		expect(report.totals.runtime).toBe(20);
		expect(report.totals.compute).toBe(70);
		expect(report.reconcile.checks).toEqual({ codingAgents: true, runtime: true, compute: true });
		expect(report.reconcile.applicationUsage).toBe(20);
		expect(report.reconcile.ledgerTotal).toBe(400);
	});

	it("never adds rework (time value) into the total", () => {
		const report = composeRepoCosts(base());
		for (const row of report.rows) expect(row.total).toBeCloseTo(row.codingAgents + row.runtime + row.compute, 2);
		expect(report.totals.total).toBe(190);
		expect(report.totals.reworkCost).toBe(500);
		const rest = report.rows.find((r) => r.unattributed)!;
		expect(rest.rework).toEqual({ hours: 1, cost: 100 });
	});

	it("marks a part it could not read and keeps the others", () => {
		const report = composeRepoCosts(base({ compute: null, appRepositories: null, rework: "no_access" }));
		expect(report.sources).toEqual({ codingAgents: "available", runtime: "available", compute: "unavailable", rework: "no_access", appRepositories: "unavailable" });
		expect(report.rows.find((r) => r.unattributed)!.runtime).toBe(20);
		expect(report.rows.every((r) => r.rework === null)).toBe(true);
		expect(report.computeWindow).toBeNull();
	});

	it("shows hours only, and says so, when no hourly rate is set", () => {
		const report = composeRepoCosts(base({ rework: { repos: [{ repoKey: "github.com/acme/shop", hours: 2, cost: null }], hours: 2, cost: null, hourlyRate: 0 } }));
		expect(report.reworkNeedsRate).toBe(true);
		expect(report.rows.find((r) => r.key === "github.com/acme/shop")!.rework).toEqual({ hours: 2, cost: null });
	});

	it("leaves out an empty Unattributed row", () => {
		const report = composeRepoCosts(
			base({
				spend: { rows: [{ repository: "https://github.com/acme/shop", withSubscriptions: 5, withoutSubscriptions: 5 }], billed: 5, listPrice: 5 },
				ledger: { total: 5, estimated: 0, applications: [] },
				compute: null,
				rework: null,
			})
		);
		expect(report.rows.map((r) => r.key)).toEqual(["github.com/acme/shop"]);
	});
});

describe("groupProjects", () => {
	it("adds each environment's ledger up per project and marks the current one", () => {
		const ledger = (total: number, estimated: number) => ({ total, estimated }) as never;
		const out = groupProjects({
			ledgers: [
				{ tenantId: "t1", projectId: "p1", projectName: "Shop", environment: "production", ledger: ledger(100, 10) },
				{ tenantId: "t2", projectId: "p1", projectName: "Shop", environment: "staging", ledger: ledger(20, 20) },
				{ tenantId: "t3", projectId: "p2", projectName: "Data", environment: "production", ledger: ledger(50, 0) },
			],
			skipped: 1,
			currentTenantId: "t2",
		});
		expect(out.available).toBe(true);
		if (!out.available) return;
		expect(out.total).toBe(170);
		expect(out.skipped).toBe(1);
		expect(out.rows.map((r) => [r.projectName, r.total, r.estimated])).toEqual([
			["Shop", 120, 30],
			["Data", 50, 0],
		]);
		expect(out.rows[0].environments.map((e) => [e.environment, e.current])).toEqual([
			["production", false],
			["staging", true],
		]);
	});
});

describe("appRepositoriesQuery", () => {
	it("reads only the last few hours of the window, by key presence, with bound times", () => {
		const end = new Date("2026-11-08T00:00:00Z");
		const q = appRepositoriesQuery("otel_traces", { start: new Date("2026-10-01T00:00:00Z"), end });
		expect(q.params).toEqual({ start: end.getTime() - APP_REPOSITORY_HOURS * 3_600_000, end: end.getTime() });
		expect(q.sql).toContain("mapContains(ResourceAttributes, 'vcs.repository.url.full')");
		expect(q.sql).toContain("mapContains(SpanAttributes, 'vcs.repository.url.full')");
		expect(q.sql.slice(q.sql.indexOf("WHERE"))).not.toContain("notEmpty(");
		expect(q.sql).toContain("LIMIT 2000");
	});

	it("keeps a shorter window as it is", () => {
		const start = new Date("2026-11-07T23:00:00Z");
		const q = appRepositoriesQuery("otel_traces", { start, end: new Date("2026-11-08T00:00:00Z") });
		expect(q.params.start).toBe(start.getTime());
	});

	it("takes each app's most frequent repository", () => {
		const map = appRepositoriesFrom([
			{ app: "a", repository: "https://github.com/acme/one", spans: 10 },
			{ app: "a", repository: "https://github.com/acme/two", spans: 2 },
			{ app: "", repository: "x", spans: 1 },
		]);
		expect(Array.from(map.entries())).toEqual([["a", "https://github.com/acme/one"]]);
	});
});

describe("readRepoCosts", () => {
	beforeEach(() => clearCommandCenterCache());

	const ledger = { total: 40, estimated: 10, currency: "USD", byApplication: [{ key: "web", label: "web", amount: 4, estimated: 4 }] };
	const spend = { currency: "USD", output: [{ repository: "https://github.com/acme/shop", withSubscriptions: 6, withoutSubscriptions: 9 }], totals: { withSubscriptions: 10, withoutSubscriptions: 12 } };
	const deps = (over: Partial<RepoCostDeps> = {}): RepoCostDeps => ({
		zone: jest.fn(async () => "UTC"),
		spendReport: jest.fn(async () => spend as never),
		ledger: jest.fn(async () => ledger as never),
		compute: jest.fn(async () => ({ apps: [{ app: "web", cost: 3 }], totals: { cost: 3 }, window: { start: "a", end: "b" } }) as never),
		appRepositories: jest.fn(async () => new Map([["web", "git@github.com:acme/shop.git"]])),
		aiCode: jest.fn(async () => ({ repos: [{ repoKey: "github.com/acme/shop", reworkHours: 2 }], reworkHours: 2, reworkCost: 200, settings: { hourlyRate: 100 } }) as never),
		environmentLedgers: jest.fn(async (_org, window, zone, readLedger) => ({
			ledgers: [{ tenantId: "t1", projectId: "p1", projectName: "Shop", environment: "production", ledger: await readLedger("t1", window, zone) }],
			skipped: [],
		})),
		...over,
	});
	const caller = { organisationId: "o1", projectId: "p1", databaseConfigId: "t1" };
	const window = { start: new Date("2026-11-01T00:02:00Z"), end: new Date("2026-11-08T00:04:59Z") };

	it("shares one spend report with the ledger and reuses the current environment's ledger for projects", async () => {
		const d = deps();
		const report = await readRepoCosts(caller, window, { canReadAiCode: true, organisationWide: true }, new Date("2026-11-08T00:05:00Z"), d);
		expect(d.spendReport).toHaveBeenCalledTimes(1);
		expect(d.ledger).toHaveBeenCalledTimes(1);
		expect((d.ledger as jest.Mock).mock.calls[0][3]).toBeInstanceOf(Promise);
		const shop = report.rows.find((r) => r.key === "github.com/acme/shop")!;
		expect([shop.codingAgents, shop.runtime, shop.compute, shop.total]).toEqual([6, 4, 3, 13]);
		expect(shop.rework).toEqual({ hours: 2, cost: 200 });
		expect(report.projects.available).toBe(true);
	});

	it("rounds the window so repeated loads share cached reads", async () => {
		const d = deps();
		await readRepoCosts(caller, window, { canReadAiCode: true, organisationWide: false }, new Date("2026-11-08T00:05:00Z"), d);
		await readRepoCosts(caller, { start: new Date("2026-11-01T00:03:00Z"), end: new Date("2026-11-08T00:01:00Z") }, { canReadAiCode: true, organisationWide: false }, new Date("2026-11-08T00:05:30Z"), d);
		expect(d.spendReport).toHaveBeenCalledTimes(1);
		expect(roundWindow(window)).toEqual({ start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-08T00:00:00Z") });
	});

	it("does not read AI code or other projects without access", async () => {
		const d = deps();
		const report = await readRepoCosts(caller, window, { canReadAiCode: false, organisationWide: false }, new Date("2026-11-08T00:05:00Z"), d);
		expect(d.aiCode).not.toHaveBeenCalled();
		expect(d.environmentLedgers).not.toHaveBeenCalled();
		expect(report.sources.rework).toBe("no_access");
		expect(report.projects).toEqual({ available: false, reason: "no_permission" });
	});

	it("keeps the page when a part fails", async () => {
		const d = deps({ compute: jest.fn(async () => Promise.reject(new Error("boom"))), appRepositories: jest.fn(async () => Promise.reject(new Error("timeout"))) });
		const report = await readRepoCosts(caller, window, { canReadAiCode: true, organisationWide: false }, new Date("2026-11-08T00:05:00Z"), d);
		expect(report.sources.compute).toBe("unavailable");
		expect(report.sources.appRepositories).toBe("unavailable");
		expect(report.rows.find((r) => r.unattributed)!.runtime).toBe(4);
	});
});
