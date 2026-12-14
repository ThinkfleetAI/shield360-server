/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing — the daily report to Base316: the previous UTC
 * day's spans, log GB and metric samples (deltas) and the month's protected
 * apps and computers, per paid organization; idempotent per organization, day
 * and meter (a reported day is never sent again; a failed one is retried with
 * the same value and key); Free, trials and self-hosted are never reported.
 */
type Report = { id: string; organisationId: string; day: Date; meter: string; value: string; idempotencyKey: string; status: string; attempts: number; lastError: string | null; reportedAt: Date | null };

const db = { reports: [] as Report[], plans: [] as Record<string, unknown>[] };
let seq = 0;

const mockPrisma = {
	organisationPlan: { findMany: jest.fn(async () => db.plans) },
	base316UsageReport: {
		upsert: jest.fn(async ({ where, create }: any) => {
			const key = where.organisationId_day_meter;
			const found = db.reports.find((r) => r.organisationId === key.organisationId && r.day.getTime() === key.day.getTime() && r.meter === key.meter);
			if (found) return { ...found };
			const row: Report = { id: `r${++seq}`, status: "pending", attempts: 0, lastError: null, reportedAt: null, ...create };
			db.reports.push(row);
			return { ...row };
		}),
		update: jest.fn(async ({ where, data }: any) => {
			const row = db.reports.find((r) => r.id === where.id)!;
			if (data.status) row.status = data.status;
			if (data.reportedAt) row.reportedAt = data.reportedAt;
			if ("lastError" in data) row.lastError = data.lastError;
			if (data.attempts?.increment) row.attempts += data.attempts.increment;
			return { ...row };
		}),
		createMany: jest.fn(async ({ data }: any) => {
			let count = 0;
			for (const row of data) {
				if (db.reports.some((r) => r.idempotencyKey === row.idempotencyKey)) continue;
				db.reports.push({ id: `r${++seq}`, attempts: 0, lastError: null, reportedAt: null, ...row });
				count += 1;
			}
			return { count };
		}),
		findMany: jest.fn(async ({ where }: any) =>
			db.reports.filter((r) => r.status === where.status && r.day >= where.day.gte && r.day < where.day.lt).map((r) => ({ ...r }))
		),
	},
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: mockPrisma }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: (id: string) => id === "demo" }));
const mockDay = jest.fn();
const mockComputers = jest.fn();
const mockApps = jest.fn();
const mockYtd = jest.fn();
jest.mock("@/lib/base316/pillar-usage", () => {
	const actual = jest.requireActual("@/lib/base316/pillar-usage");
	return {
		limitKeyOf: actual.limitKeyOf,
		annualPeriod: actual.annualPeriod,
		yearToDate: (...a: unknown[]) => mockYtd(...a),
		dayUsage: (...a: unknown[]) => mockDay(...a),
		activeComputers: (...a: unknown[]) => mockComputers(...a),
		protectedAppCount: (...a: unknown[]) => mockApps(...a),
	};
});

import { reportPillarUsageToBase316 } from "@/lib/billing/usage-recorder";

const NOW = new Date("2026-11-18T02:00:00Z");
const planRecord = (organisationId: string, over: Record<string, unknown> = {}) => ({
	organisationId,
	plan: "team",
	status: "active",
	seats: 1,
	limitOverrides: null,
	currentPeriodEnd: null,
	trialEndsAt: null,
	cancelAtPeriodEnd: false,
	base316PlanKey: "saas_team_monthly",
	base316SubscriptionCreatedAt: new Date("2026-11-10"),
	addOns: null,
	effectiveLimits: null,
	...over,
});
const lease = async <T,>(task: () => Promise<T>) => ({ ran: true, result: await task() });
const sleep = jest.fn(async () => undefined);

beforeEach(() => {
	jest.clearAllMocks();
	db.reports = [];
	db.plans = [planRecord("org-team")];
	mockDay.mockResolvedValue({ spans: 2_500_000, logGb: 1.23456789, metricSamples: 40_000_000 });
	mockComputers.mockResolvedValue(7);
	mockApps.mockResolvedValue(5);
});

describe("self-hosted", () => {
	it("reports nothing and reads nothing", async () => {
		const record = jest.fn();
		expect(await reportPillarUsageToBase316({ now: NOW, enabled: () => false, record, lease, sleep })).toBeNull();
		expect(record).not.toHaveBeenCalled();
		expect(mockPrisma.organisationPlan.findMany).not.toHaveBeenCalled();
	});
});

describe("a paid organization", () => {
	it("reports yesterday's deltas and the month's counts, one event per meter, keyed by organization, day and meter", async () => {
		const record = jest.fn(async () => ({ id: "evt", duplicate: false }));
		const summary = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		expect(summary).toMatchObject({ day: "2026-11-17", organisations: 1, recorded: 5, failed: 0 });
		const calls = record.mock.calls.map((c: any[]) => c[0]);
		expect(calls.map((c) => [c.event, c.payload.value])).toEqual([
			["shield360.telemetry_spans", 2_500_000],
			["shield360.log_gb", 1.23456789],
			["shield360.metric_samples", 40_000_000],
			// Team includes 3 protected apps and 5 computers; no add-ons bought, so the counts go as they are.
			["shield360.protected_apps", 5],
			["shield360.computers", 7],
		]);
		expect(calls[0]).toMatchObject({ externalId: "org-team", idempotencyKey: "shield360-usage:org-team:2026-11:2026-11-17:spans", occurredAt: "2026-11-17T23:59:59.000Z", payload: { day: "2026-11-17" } });
		expect(calls[3].payload).toEqual({ month: "2026-11", value: 5 });
		// SHIELD: SaaS telemetry lives in Shield360-managed ClickHouse: no bring-your-own meters are reported.
		expect(calls.some((c) => /_byo$/.test(c.event))).toBe(false);
		expect(mockDay).toHaveBeenCalledWith("org-team", "2026-11-17");
		expect(db.reports.every((r) => r.status === "reported")).toBe(true);
	});

	it("never reports a day twice: a second run sends nothing", async () => {
		const record = jest.fn(async () => ({ id: "evt", duplicate: false }));
		await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		record.mockClear();
		// Later counts differ: the reported value stands.
		mockDay.mockResolvedValue({ spans: 9_999_999, logGb: 9, metricSamples: 9 });
		const again = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		expect(record).not.toHaveBeenCalled();
		expect(again).toMatchObject({ recorded: 0, alreadyReported: 5 });
		expect(db.reports.find((r) => r.meter === "spans")!.value).toBe("2500000");
	});

	it("retries a failed send, then leaves it pending and sends the same value under the same key next time", async () => {
		const failing = jest.fn(async () => {
			throw Object.assign(new Error("Base316 /v1/events failed: HTTP 503"), { status: 503 });
		});
		const first = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record: failing, lease, sleep });
		expect(first).toMatchObject({ recorded: 0, failed: 5 });
		// Three attempts each, waiting between them.
		expect(failing).toHaveBeenCalledTimes(15);
		expect(sleep).toHaveBeenCalledWith(500);
		expect(db.reports.every((r) => r.status === "pending" && r.attempts === 3 && r.lastError === "http_503")).toBe(true);

		// The next day's run: the pending rows go again, same key, same value; a duplicate is fine.
		mockDay.mockResolvedValue({ spans: 1, logGb: 0, metricSamples: 0 });
		const ok = jest.fn(async (input: any) => ({ id: "evt", duplicate: input.idempotencyKey.includes("2026-11-17") }));
		const next = await reportPillarUsageToBase316({ now: new Date("2026-11-19T02:00:00Z"), enabled: () => true, record: ok, lease, sleep });
		const resent = ok.mock.calls.map((c: any[]) => c[0]).filter((c) => c.idempotencyKey.includes("2026-11-17"));
		expect(resent).toHaveLength(5);
		expect(resent.find((c) => c.event === "shield360.telemetry_spans")!.payload.value).toBe(2_500_000);
		expect(next).toMatchObject({ day: "2026-11-18", duplicates: 5, recorded: 5 });
		expect(db.reports.every((r) => r.status === "reported")).toBe(true);
	});

	it("does not retry a refusal that will not change (a 4xx)", async () => {
		const refused = jest.fn(async () => {
			throw Object.assign(new Error("HTTP 404"), { status: 404 });
		});
		await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record: refused, lease, sleep });
		expect(refused).toHaveBeenCalledTimes(5);
	});

	it("subtracts the extra apps and computers already bought as add-ons", async () => {
		db.plans = [planRecord("org-team", { effectiveLimits: { productionApps: 4, computers: 7 } })];
		const record = jest.fn(async () => ({ id: "evt", duplicate: false }));
		await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		const value = (event: string) => (record.mock.calls.map((c: any[]) => c[0]).find((c) => c.event === event) as any).payload.value;
		expect(value("shield360.protected_apps")).toBe(4);
		expect(value("shield360.computers")).toBe(5);
	});
});

// OWNER 2026-11-18: annual plans are metered too, billed at the year's end.
describe("an annual subscription", () => {
	const annual = () => planRecord("org-year", { base316PlanKey: "saas_team_annual", currentPeriodEnd: new Date("2027-03-01T00:00:00Z") });

	it("is reported daily like a monthly one", async () => {
		db.plans = [annual()];
		mockYtd.mockResolvedValue({ spans: 0, logGb: 0, metricSamples: 0, since: null });
		const record = jest.fn(async () => ({ id: "evt", duplicate: false }));
		const summary = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		expect(summary).toMatchObject({ organisations: 1, recorded: 5, annualAlerts: 0 });
		expect((record.mock.calls[0] as any[])[0]).toMatchObject({ externalId: "org-year", idempotencyKey: "shield360-usage:org-year:2026-11:2026-11-17:spans" });
	});

	it("alerts once at 80% and once at 100% of the year's allowance (monthly × 12), never again that year", async () => {
		db.plans = [annual()];
		const emit = jest.fn(async () => undefined);
		const record = jest.fn(async () => ({ id: "evt", duplicate: false }));
		// Team: 1M spans a month, so 12M a year.
		mockYtd.mockResolvedValue({ spans: 10_000_000, logGb: 1, metricSamples: 0, since: new Date("2026-03-01") });
		const first = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep, emit });
		expect(first?.annualAlerts).toBe(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ organisationId: "org-year", kind: "billing.annual_allowance_warning", dedupeKey: "annual-allowance:org-year:2026-03-01:spans:80", link: "/settings/billing" }));
		mockYtd.mockResolvedValue({ spans: 12_500_000, logGb: 1, metricSamples: 0, since: new Date("2026-03-01") });
		emit.mockClear();
		await reportPillarUsageToBase316({ now: new Date("2026-11-19T02:00:00Z"), enabled: () => true, record, lease, sleep, emit });
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "billing.annual_allowance_reached", severity: "critical" }));
		emit.mockClear();
		await reportPillarUsageToBase316({ now: new Date("2026-11-20T02:00:00Z"), enabled: () => true, record, lease, sleep, emit });
		expect(emit).not.toHaveBeenCalled();
		// The claims are never sent to Base316, nor summed as usage.
		expect(record.mock.calls.every((c: any[]) => !String(c[0].idempotencyKey).startsWith("annual-alert"))).toBe(true);
	});

	it("a monthly subscription gets no year alerts", async () => {
		const emit = jest.fn(async () => undefined);
		mockYtd.mockResolvedValue({ spans: 1e12, logGb: 1e6, metricSamples: 1e12, since: null });
		await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record: jest.fn(async () => ({ id: "e", duplicate: false })), lease, sleep, emit });
		expect(emit).not.toHaveBeenCalled();
		expect(mockYtd).not.toHaveBeenCalled();
	});
});

describe("who is not reported", () => {
	it("skips Free, trials, lapsed plans, legacy Team keys and the demo", async () => {
		db.plans = [
			planRecord("org-free", { plan: "personal", base316PlanKey: "saas_free" }),
			planRecord("org-trial", { status: "trialing" }),
			planRecord("org-cancelled", { status: "canceled" }),
			planRecord("org-legacy", { base316PlanKey: "team" }),
			planRecord("demo"),
		];
		const record = jest.fn();
		const summary = await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease, sleep });
		expect(summary).toMatchObject({ organisations: 0, skipped: 5 });
		expect(record).not.toHaveBeenCalled();
	});

	it("does nothing while another pod holds the lease", async () => {
		const record = jest.fn();
		const held = async () => ({ ran: false });
		expect(await reportPillarUsageToBase316({ now: NOW, enabled: () => true, record, lease: held, sleep })).toBeNull();
		expect(record).not.toHaveBeenCalled();
	});
});
