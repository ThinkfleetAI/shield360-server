/**
 * @jest-environment node
 *
 * SHIELD: usage metering — the daily job. It writes one snapshot per
 * organisation and month (and the install's own row on a self-hosted
 * deployment, people merged across organisations), finalises the month
 * before once, and raises each 90%/100% threshold once a month. Nothing
 * here can refuse anything.
 */
type Row = Record<string, any>;
const tables: Record<string, Row[]> = {};
const t = (name: string) => (tables[name] ??= []);

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisation: { findMany: async () => t("organisation").map((o) => ({ id: o.id })) },
		databaseConfig: {
			findMany: async ({ where }: any) => t("databaseConfig").filter((c) => c.organisationId === where.project.organisationId),
		},
		collectorDevice: { findMany: async ({ where }: any) => t("collectorDevice").filter((d) => where.databaseConfigId.in.includes(d.databaseConfigId)) },
		usageSnapshot: {
			findMany: async ({ where }: any) =>
				t("usageSnapshot").filter(
					(r) =>
						(where.month === undefined || (typeof where.month === "string" ? r.month === where.month : where.month.in.includes(r.month))) &&
						(where.final === undefined || r.final === where.final) &&
						(where.organisationId === undefined || r.organisationId === where.organisationId)
				),
			findUnique: async ({ where }: any) => t("usageSnapshot").find((r) => r.id === where.id) ?? null,
			upsert: async ({ where, create, update }: any) => {
				const row = t("usageSnapshot").find((r) => r.id === where.id);
				if (row) Object.assign(row, update);
				else t("usageSnapshot").push({ alertedUsers: 0, alertedApps: 0, ...create });
				return row;
			},
			update: async ({ where, data }: any) => Object.assign(t("usageSnapshot").find((r) => r.id === where.id)!, data),
		},
	},
}));
const licenseRequired = jest.fn(() => false);
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => licenseRequired() }));
const getLicenseStatus = jest.fn();
jest.mock("@/lib/licensing/status", () => ({ getLicenseStatus: () => getLicenseStatus() }));
const channel = jest.fn(() => null as string | null);
const entitlementsFor = jest.fn();
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/modules/entitlements", () => ({ moduleChannel: () => channel(), entitlementsFor: (id: string) => entitlementsFor(id) }));

import { runUsageMetering } from "@/lib/usage/job";
import type { UsageQuery } from "@/lib/usage/collect";

const NOW = new Date("2026-10-19T00:41:00Z");

/** Each environment's people (as collector usage rows) and LLM spans. */
function telemetry(people: Record<string, { collector_id: string; user_name: string; host_name: string }[]>, spans: Record<string, Row[]> = {}): UsageQuery {
	return async <T,>(sql: string, tenantId: string) => {
		if (sql.includes("otel_traces")) return (spans[tenantId] || []) as T[];
		if (sql.includes("shield360_collector_usage")) return (people[tenantId] || []) as T[];
		return [] as T[];
	};
}

beforeEach(() => {
	for (const k of Object.keys(tables)) delete tables[k];
	jest.clearAllMocks();
	licenseRequired.mockReturnValue(false);
	channel.mockReturnValue(null);
	t("organisation").push({ id: "org_a" }, { id: "org_b" });
	t("databaseConfig").push(
		{ id: "cfg_a", organisationId: "org_a", environment: "production", host: "ch", port: "8123", database: "a" },
		{ id: "cfg_b", organisationId: "org_b", environment: "production", host: "ch", port: "8123", database: "b" }
	);
	t("collectorDevice").push(
		{ id: "m1", databaseConfigId: "cfg_a", kind: "machine", username: "rrader", hostname: "laptop" },
		{ id: "b1", databaseConfigId: "cfg_a", kind: "browser", username: "", hostname: "browser:1" },
		{ id: "m2", databaseConfigId: "cfg_b", kind: "machine", username: "", hostname: "pc" }
	);
});

const people = {
	cfg_a: [
		{ collector_id: "m1", user_name: "rrader", host_name: "laptop" },
		{ collector_id: "b1", user_name: "r.rader@contoso.com", host_name: "browser:1" },
		{ collector_id: "b1", user_name: "ann@contoso.com", host_name: "browser:1" },
	],
	cfg_b: [{ collector_id: "m2", user_name: "ann@contoso.com", host_name: "pc" }],
};

describe("runUsageMetering", () => {
	it("writes each organization's month, and finalizes the month before once", async () => {
		const emit = jest.fn(async () => undefined);
		const summary = await runUsageMetering({ now: NOW, query: telemetry(people, { cfg_a: [{ service: "bot", environment: "", calls: 12 }] }), emit });
		expect(summary).toMatchObject({ month: "2026-10", organisations: 2, failed: 0, alerts: 0 });
		const a = t("usageSnapshot").find((r) => r.id === "org_a:2026-10")!;
		expect(a).toMatchObject({ organisationId: "org_a", monitoredPeople: 2, productionApps: 1, appCalls: BigInt(12), final: false });
		expect(t("usageSnapshot").find((r) => r.id === "org_a:2026-09")).toMatchObject({ final: true });
		// Nothing self-hosted: no install row, and no allowances, so no alerts.
		expect(t("usageSnapshot").some((r) => r.id.startsWith("deployment:"))).toBe(false);
		expect(emit).not.toHaveBeenCalled();

		await runUsageMetering({ now: NOW, query: telemetry(people), emit });
		// The final month before is not recounted.
		expect(t("usageSnapshot").filter((r) => r.month === "2026-09")).toHaveLength(2);
		expect(t("usageSnapshot").find((r) => r.id === "org_a:2026-09")).toMatchObject({ productionApps: 1 });
	});

	it("self-hosted: the install's row merges people across organizations, and the license alerts every organization once per threshold", async () => {
		licenseRequired.mockReturnValue(true);
		getLicenseStatus.mockResolvedValue({ license: { users: 3, apps: 10 } });
		const emit = jest.fn(async () => undefined);
		await runUsageMetering({ now: NOW, query: telemetry(people), emit });
		const install = t("usageSnapshot").find((r) => r.id === "deployment:2026-10")!;
		// ann is in both organisations: 2 + 1 per organisation, 2 for the install.
		expect(install).toMatchObject({ organisationId: null, monitoredPeople: 2 });
		expect(emit).not.toHaveBeenCalled();

		const more = { ...people, cfg_b: [...people.cfg_b, { collector_id: "m2", user_name: "zed@contoso.com", host_name: "pc" }] };
		await runUsageMetering({ now: NOW, query: telemetry(more), emit });
		expect(emit).toHaveBeenCalledTimes(2);
		expect(emit.mock.calls.map((c: any[]) => [c[0].organisationId, c[0].kind, c[0].attributes.threshold])).toEqual([
			["org_a", "usage.threshold", 100],
			["org_b", "usage.threshold", 100],
		]);
		const alert = (emit.mock.calls[0] as any[])[0];
		expect(alert.link).toBe("/settings/license");
		expect(JSON.stringify(alert)).not.toMatch(/contoso/);

		await runUsageMetering({ now: NOW, query: telemetry(more), emit });
		expect(emit).toHaveBeenCalledTimes(2);
	});

	it("hosted: each organization against its plan's monitored-employee seats, 90% then 100%", async () => {
		channel.mockReturnValue("hosted");
		entitlementsFor.mockImplementation(async (id: string) => ({
			grants: id === "org_a" ? [{ module: "finance", source: "subscription", seats: 2, startsAt: null, endsAt: null }] : [],
		}));
		const emit = jest.fn(async () => undefined);
		await runUsageMetering({ now: NOW, query: telemetry(people), emit });
		expect(emit.mock.calls.map((c: any[]) => [c[0].organisationId, c[0].attributes.threshold, c[0].link])).toEqual([["org_a", 100, "/settings/billing"]]);
		expect(t("usageSnapshot").find((r) => r.id === "org_a:2026-10")).toMatchObject({ alertedUsers: 100, alertedApps: 0 });
	});

	it("an organization whose telemetry cannot be read is counted as failed, not as zero people alerted on", async () => {
		const emit = jest.fn(async () => undefined);
		const summary = await runUsageMetering({
			now: NOW,
			query: async () => {
				throw new Error("down");
			},
			emit,
		});
		expect(summary.failed).toBe(4);
		expect(emit).not.toHaveBeenCalled();
		// A month that could not be read is not final: the next run counts it again.
		expect(t("usageSnapshot").find((r) => r.id === "org_a:2026-09")).toMatchObject({ final: false });
	});

	// SHIELD: application logs — the month's log volume, measured and never limited.
	it("measures each organization's log bytes, the install's as their sum, and a missing logs table as none", async () => {
		licenseRequired.mockReturnValue(true);
		getLicenseStatus.mockResolvedValue({ license: null });
		const sqls: string[] = [];
		const query: UsageQuery = async <T,>(sql: string, tenantId: string) => {
			sqls.push(sql);
			if (!sql.includes("FROM otel_logs")) return [] as T[];
			if (tenantId === "cfg_b") throw new Error("Code: 60. DB::Exception: Table b.otel_logs does not exist. (UNKNOWN_TABLE)");
			return [{ bytes: "1500000000" }] as T[];
		};
		const summary = await runUsageMetering({ now: NOW, query, emit: jest.fn(async () => undefined) });
		expect(summary.failed).toBe(0);
		const row = (id: string) => t("usageSnapshot").find((r) => r.id === id);
		expect(row("org_a:2026-10")?.logBytes).toBe(BigInt(1_500_000_000));
		expect(row("org_b:2026-10")?.logBytes).toBe(BigInt(0));
		expect(row("deployment:2026-10")?.logBytes).toBe(BigInt(1_500_000_000));
		// Shield360's own collector events are not the customer's logs.
		const logSql = sqls.find((sql) => sql.includes("FROM otel_logs"))!;
		expect(logSql).toContain("ResourceAttributes['shield360.collector.id'] = ''");
		expect(logSql).toContain("length(Body)");
	});
});
