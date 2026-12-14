/**
 * @jest-environment node
 *
 * SHIELD: runtime protection retention — the tenant's periods (pure rules),
 * the purge that applies a shorter one (one tenant only, only what shrank,
 * claimed, never throws), the expiry stamped at ingest, and the ClickHouse
 * migration that moves existing tables onto per-row expiry.
 */
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/clickhouse/migrations/migration-helper", () => ({ __esModule: true, default: jest.fn(async () => ({ queriesRun: true })) }));

import AddRaspRetentionMigration, { raspRetentionQueries } from "@/clickhouse/migrations/add-rasp-retention-migration";
import migrationHelper from "@/clickhouse/migrations/migration-helper";
import { stampRaspExpiry } from "@/lib/platform/collector/ingest";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import {
	choosesRaspRetention,
	effectiveRaspRetention,
	NO_RASP_RETENTION,
	parseRaspRetention,
	raspRetentionFromRow,
	shortenedRaspPeriods,
	validateRaspRetentionOverride,
} from "@/lib/platform/retention/rasp-retention";
import { purgeShortenedRasp, raspPurgeStatements } from "@/lib/platform/retention/rasp-retention-apply";

beforeEach(() => {
	jest.clearAllMocks();
	mockConsume.mockResolvedValue({ allowed: true, resetMs: 0 });
});

describe("the periods", () => {
	it("defaults to 400, 90 and 30 days, an environment only shortens, snippets never outlive events", () => {
		expect(effectiveRaspRetention(NO_RASP_RETENTION)).toEqual({ events: 400, components: 90, snippets: 30 });
		expect(effectiveRaspRetention({ events: 700, components: 30, snippets: 10 }, { events: 900, components: 7, snippets: null })).toEqual({ events: 700, components: 7, snippets: 10 });
		expect(effectiveRaspRetention({ events: 14, components: null, snippets: null })).toMatchObject({ events: 14, snippets: 14 });
		expect(effectiveRaspRetention(NO_RASP_RETENTION, { events: 5, components: null, snippets: null })).toMatchObject({ events: 5, snippets: 5 });
	});

	it("accepts whole days in range, or null for the default", () => {
		expect(parseRaspRetention({ events: 1, components: 3650, snippets: 30 })).toEqual({ ok: true, value: { events: 1, components: 3650, snippets: 30 } });
		expect(parseRaspRetention({})).toEqual({ ok: true, value: NO_RASP_RETENTION });
		for (const bad of [{ events: 0 }, { events: 3651 }, { snippets: 31 }, { components: 2.5 }, { events: "9" }, null, [1]]) expect(parseRaspRetention(bad).ok).toBe(false);
	});

	it("refuses an environment period longer than the organisation's, and drops one equal to it", () => {
		expect(validateRaspRetentionOverride({ events: 401 }, NO_RASP_RETENTION)).toEqual({ ok: false, reason: "widens", kind: "events" });
		expect(validateRaspRetentionOverride({ events: 400, components: 30 }, NO_RASP_RETENTION)).toEqual({ ok: true, value: { events: null, components: 30, snippets: null } });
	});

	it("reads only valid stored values and names the periods a change shortens", () => {
		expect(raspRetentionFromRow({ raspEventsDays: 30, raspComponentsDays: -1, raspSnippetsDays: 99 })).toEqual({ events: 30, components: null, snippets: null });
		expect(choosesRaspRetention({ raspEventsDays: null })).toBe(false);
		expect(choosesRaspRetention({ raspSnippetsDays: 5 })).toBe(true);
		expect(shortenedRaspPeriods({ events: 400, components: 90, snippets: 30 }, { events: 400, components: 120, snippets: 7 })).toEqual({ snippets: 7 });
	});
});

describe("the purge", () => {
	it("touches one tenant's rows only, and only the periods that shrank", () => {
		const all = raspPurgeStatements("cfg_a", { events: 10, snippets: 2, components: 5 });
		// SHIELD: passive IAST — vulnerability reports follow the events' period (two more statements).
		expect(all).toHaveLength(7);
		for (const s of all) {
			expect(s.query).toContain(tenantPredicate("cfg_a"));
			expect(s.query).toMatch(/^ALTER TABLE shield360_rasp_(events|components|vulnerabilities) (DELETE|UPDATE) /);
		}
		expect(raspPurgeStatements("cfg_a", { snippets: 2 }).map((s) => s.kind)).toEqual(["snippets"]);
		expect(raspPurgeStatements("cfg_a", {})).toEqual([]);
	});

	it("refuses a missing tenant or an invalid period", () => {
		expect(() => raspPurgeStatements("x' OR 1=1", { events: 1 })).toThrow();
		expect(() => raspPurgeStatements("cfg_a", { events: 0 })).toThrow();
		expect(() => raspPurgeStatements("cfg_a", { snippets: 31 })).toThrow();
	});

	it("runs each statement on the tenant's connection, and reports busy when another purge holds the claim", async () => {
		const exec = jest.fn(async () => ({ err: null }));
		const outcome = await purgeShortenedRasp("cfg_a", { events: 10 }, exec);
		expect(outcome.status).toBe("applied");
		expect(exec).toHaveBeenCalledTimes(4);
		for (const call of exec.mock.calls as unknown as [unknown, string, string][]) expect(call.slice(1)).toEqual(["exec", "cfg_a"]);
		expect(mockConsume).toHaveBeenCalledWith("rasp-retention-purge:cfg_a", 1, expect.any(Number));

		mockConsume.mockResolvedValue({ allowed: false, resetMs: 1000 });
		exec.mockClear();
		expect((await purgeShortenedRasp("cfg_a", { events: 10 }, exec)).status).toBe("busy");
		expect(exec).not.toHaveBeenCalled();
	});

	it("never throws: a failed statement is reported, a missing table is nothing to remove", async () => {
		const failing = jest.fn(async () => ({ err: "Code: 341. something broke" }));
		const failed = await purgeShortenedRasp("cfg_a", { components: 5 }, failing);
		expect(failed.status).toBe("failed");
		expect(failed.statements.every((s) => !s.ok)).toBe(true);
		const missing = jest.fn(async () => ({ err: "Table shield360_rasp_components doesn't exist" }));
		expect((await purgeShortenedRasp("cfg_a", { components: 5 }, missing)).status).toBe("applied");
		const throwing = jest.fn(async () => {
			throw new Error("down");
		});
		await expect(purgeShortenedRasp("cfg_a", { components: 5 }, throwing)).resolves.toMatchObject({ status: "failed" });
		expect((await purgeShortenedRasp("cfg_a", {})).status).toBe("nothing");
	});
});

describe("expiry at ingest", () => {
	it("stamps each row from the tenant's periods", () => {
		const event: Record<string, string | number> = { occurred_at: "2026-10-29 10:00:00.000" };
		stampRaspExpiry(COLLECTOR_TABLES.raspEvents, event, { events: 60, components: 90, snippets: 7 });
		expect(event).toMatchObject({ expires_at: "2026-12-28 10:00:00", snippet_expires_at: "2026-11-05 10:00:00" });
		const component: Record<string, string | number> = { seen_at: "2026-10-29 10:00:00.000" };
		stampRaspExpiry(COLLECTOR_TABLES.raspComponents, component, { events: 60, components: 14, snippets: 7 });
		expect(component.expires_at).toBe("2026-11-12 10:00:00");
		const other: Record<string, string | number> = { occurred_at: "2026-10-29 10:00:00.000" };
		stampRaspExpiry(COLLECTOR_TABLES.guardEvents, other, { events: 60, components: 14, snippets: 7 });
		expect(other.expires_at).toBeUndefined();
	});
});

describe("the migration", () => {
	it("adds the expiry columns and moves both tables' TTLs onto them, idempotently", async () => {
		const queries = raspRetentionQueries();
		expect(queries.filter((q) => q.includes("ADD COLUMN")).every((q) => q.includes("ADD COLUMN IF NOT EXISTS"))).toBe(true);
		expect(queries).toContain("ALTER TABLE shield360_rasp_events MODIFY TTL expires_at DELETE");
		expect(queries).toContain("ALTER TABLE shield360_rasp_components MODIFY TTL expires_at DELETE");
		expect(queries).toContain("ALTER TABLE shield360_rasp_events MODIFY COLUMN snippet String TTL snippet_expires_at");
		// Rows written before keep the periods the tables had.
		expect(queries.join("\n")).toContain("DEFAULT toDateTime(occurred_at) + INTERVAL 400 DAY");
		expect(queries.join("\n")).toContain("DEFAULT toDateTime(seen_at) + INTERVAL 90 DAY");
		await AddRaspRetentionMigration("cfg_a");
		expect((migrationHelper as jest.Mock).mock.calls[0][0]).toMatchObject({ clickhouseMigrationId: "add-rasp-retention", queries });
	});
});
