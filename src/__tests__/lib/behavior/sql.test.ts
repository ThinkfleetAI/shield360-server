/**
 * @jest-environment node
 *
 * The behavior engine's SQL: raw reads are held to the run's window with
 * bound parameters and a row limit; collector reads carry the tenant's
 * filter; baselines read only the engine's compact series, for every app.
 */
import { SQL_LIMITS, historyQuery, iastQuery, knownTemplatesQuery, lastTickQuery, logCountsQuery, logSamplesQuery, raspQuery, spansQuery } from "@/lib/behavior/sql";
import { SERIES_TABLE } from "@/lib/behavior/schema";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const window = { from: Date.UTC(2026, 9, 30, 11, 0), to: Date.UTC(2026, 9, 30, 12, 0) };

describe("raw reads", () => {
	it("bind the window and limit their rows", () => {
		for (const q of [spansQuery(window, 6), logCountsQuery(window, 6), logSamplesQuery(window)]) {
			expect(q.sql).toMatch(/>= (fromUnixTimestamp64Milli|toDateTime)\(\{from:/);
			expect(q.sql).toMatch(/< (fromUnixTimestamp64Milli|toDateTime)\(\{to:/);
			expect(q.sql).toMatch(/LIMIT \{limit:UInt32\}/);
			expect(Number(q.params.limit)).toBeLessThanOrEqual(SQL_LIMITS.entitiesPerBucket * 6);
		}
		expect(spansQuery(window, 6).params).toMatchObject({ from: window.from, to: window.to });
		expect(logCountsQuery(window, 6).params).toMatchObject({ from: window.from / 1000, to: window.to / 1000 });
	});

	it("never select a raw log body beyond the first 512 characters, or any span attribute value beyond counts", () => {
		expect(logSamplesQuery(window).sql).toContain("substring(Body, 1, 512)");
		expect(spansQuery(window, 1).sql).not.toMatch(/SELECT[^]*SpanAttributes\[[^\]]+\]\s+AS/);
	});

	it("hold collector reads to the tenant", () => {
		for (const q of [raspQuery("cfg_a", window, 6), iastQuery("cfg_a", window)]) {
			expect(q.sql).toContain(tenantPredicate("cfg_a"));
			expect(q.sql).toMatch(/LIMIT/);
		}
		// Both the outer read and the fingerprint lookup of IAST carry it.
		expect(iastQuery("cfg_a", window).sql.split(tenantPredicate("cfg_a")).length - 1).toBe(2);
		expect(() => raspQuery("bad id'", window, 1)).toThrow();
	});
});

describe("the engine's own tables", () => {
	it("compute baselines from the compact series only, for every app, bounded", () => {
		const q = historyQuery({ since: window.from - 28 * 86_400_000, until: window.to, recentFrom: window.from - 86_400_000, hours: [11], signals: ["error_rate"] });
		expect(q.sql).toContain(`FROM ${SERIES_TABLE}`);
		expect(q.sql).not.toMatch(/otel_|shield360_rasp/);
		expect(q.sql).not.toMatch(/entity IN/);
		expect(q.sql).toMatch(/toHour\(bucket_start\) IN \{hours:Array\(UInt8\)\}/);
		expect(q.params.limit).toBe(SQL_LIMITS.historySeries);
	});

	it("look back a bounded time for the last tick and known templates by hash", () => {
		expect(lastTickQuery(window.to).params.since).toBe((window.to - 86_400_000) / 1000);
		expect(knownTemplatesQuery(["abc"], ["checkout"]).params).toEqual({ hashes: ["abc"], entities: ["checkout"] });
	});
});
