/**
 * @jest-environment node
 *
 * SHIELD: log retention — the period's rules (an environment keeps logs for
 * less, never more, than its organisation), the presets, the TTL statements
 * and what a change would do, shown before it is confirmed.
 */
import {
	DEFAULT_LOG_RETENTION_HOURS,
	effectiveLogRetentionHours,
	EU_AI_ACT_LOG_RETENTION_DAYS,
	LOG_RETENTION_TABLES,
	logRetentionTtlQuery,
	meetsEuLogRetention,
	parseLogRetention,
	previewLogRetention,
	suggestsEuLogRetentionPreset,
	validateLogRetentionOverride,
} from "@/lib/platform/retention/log-retention";
import { CONTROL_TARGETS } from "@/lib/platform/governance/controls/types";
import { OTEL_TTL_HOURS } from "@/lib/platform/otlp/schema";

describe("the periods", () => {
	it("keeps the minimal default and puts the EU AI Act preset at the check's six months", () => {
		expect(DEFAULT_LOG_RETENTION_HOURS).toBe(OTEL_TTL_HOURS);
		expect(EU_AI_ACT_LOG_RETENTION_DAYS).toBe(CONTROL_TARGETS.logRetentionMinDays);
		expect(EU_AI_ACT_LOG_RETENTION_DAYS).toBe(183);
		expect(meetsEuLogRetention(DEFAULT_LOG_RETENTION_HOURS)).toBe(false);
		expect(meetsEuLogRetention(183 * 24)).toBe(true);
		expect(meetsEuLogRetention(183 * 24 - 1)).toBe(false);
		expect(meetsEuLogRetention(null)).toBe(true);
	});

	it("an environment's period can only shorten the organization's", () => {
		expect(effectiveLogRetentionHours(null, null)).toBe(DEFAULT_LOG_RETENTION_HOURS);
		expect(effectiveLogRetentionHours(183, null)).toBe(183 * 24);
		expect(effectiveLogRetentionHours(183, 30)).toBe(30 * 24);
		// An override longer than the organisation (left from before it lowered) is clamped on read.
		expect(effectiveLogRetentionHours(null, 365)).toBe(DEFAULT_LOG_RETENTION_HOURS);
	});
});

describe("parseLogRetention", () => {
	it("takes a preset, a whole number of days, or null for the default", () => {
		expect(parseLogRetention({ preset: "eu_ai_act_logs" })).toEqual({ ok: true, value: 183, preset: "eu_ai_act_logs" });
		expect(parseLogRetention({ preset: "default" })).toEqual({ ok: true, value: null, preset: "default" });
		expect(parseLogRetention({ days: 400 })).toEqual({ ok: true, value: 400, preset: null });
		expect(parseLogRetention({ days: null })).toEqual({ ok: true, value: null, preset: null });
	});

	it("refuses anything else", () => {
		for (const body of [null, [], "183", {}, { preset: "forever" }, { days: 0 }, { days: 1.5 }, { days: 3651 }, { days: "183" }]) {
			expect(parseLogRetention(body)).toEqual({ ok: false, reason: "shape" });
		}
	});
});

describe("validateLogRetentionOverride", () => {
	it("allows an environment less than the organization, and refuses more", () => {
		expect(validateLogRetentionOverride({ days: 30 }, 183)).toEqual({ ok: true, value: 30, preset: null });
		expect(validateLogRetentionOverride({ days: 365 }, 183)).toEqual({ ok: false, reason: "widens" });
		// The organisation on the default (730 hours): 183 days would keep more.
		expect(validateLogRetentionOverride({ days: 183 }, null)).toEqual({ ok: false, reason: "widens" });
		expect(validateLogRetentionOverride({ days: 7 }, null)).toEqual({ ok: true, value: 7, preset: null });
	});

	it("drops a period equal to the organization's and follows it on null", () => {
		expect(validateLogRetentionOverride({ days: 183 }, 183)).toEqual({ ok: true, value: null, preset: null });
		expect(validateLogRetentionOverride({ days: null }, 183)).toEqual({ ok: true, value: null, preset: null });
		expect(validateLogRetentionOverride({ days: -1 }, 183)).toEqual({ ok: false, reason: "shape" });
		expect(validateLogRetentionOverride("x", 183)).toEqual({ ok: false, reason: "shape" });
	});
});

describe("logRetentionTtlQuery", () => {
	it("sets each log table's delete TTL on the column the exporter's DDL counts from", () => {
		expect(LOG_RETENTION_TABLES.map((t) => logRetentionTtlQuery(t, 4392))).toEqual([
			"ALTER TABLE otel_traces MODIFY TTL toDateTime(Timestamp) + toIntervalHour(4392)",
			"ALTER TABLE otel_traces_trace_id_ts MODIFY TTL toDateTime(Start) + toIntervalHour(4392)",
			"ALTER TABLE otel_logs MODIFY TTL TimestampTime + toIntervalHour(4392)",
		]);
	});

	it("leaves metrics alone", () => {
		expect(LOG_RETENTION_TABLES.map((t) => t.table).some((t) => t.startsWith("otel_metrics"))).toBe(false);
	});

	it("refuses anything but a whole number of hours in range", () => {
		const [traces] = LOG_RETENTION_TABLES;
		for (const hours of [0, -1, 1.5, Number.NaN, 3650 * 24 + 1]) expect(() => logRetentionTtlQuery(traces, hours)).toThrow();
	});
});

describe("previewLogRetention", () => {
	const envs = [
		{ databaseConfigId: "cfg_a", name: "Production", projectName: "App", overrideDays: null, appliedHours: 730 },
		{ databaseConfigId: "cfg_b", name: "Sandbox", projectName: "App", overrideDays: 7, appliedHours: 168 },
	];

	it("shows the tables, each environment before and after, and how much more the tables hold", () => {
		const p = previewLogRetention(null, 183, envs);
		expect(p.tables).toEqual(["otel_traces", "otel_traces_trace_id_ts", "otel_logs"]);
		expect(p.beforeHours).toBe(730);
		expect(p.afterHours).toBe(4392);
		expect(p.storageFactor).toBe(6);
		expect(p.changes).toBe(true);
		expect(p.environments).toEqual([
			expect.objectContaining({ databaseConfigId: "cfg_a", beforeHours: 730, afterHours: 4392, narrowed: false, deletes: false, meetsEuAiAct: true }),
			// The sandbox keeps its own shorter period.
			expect.objectContaining({ databaseConfigId: "cfg_b", beforeHours: 168, afterHours: 168, narrowed: true, deletes: false, meetsEuAiAct: false }),
		]);
	});

	it("says lowering deletes rows", () => {
		const p = previewLogRetention(183, null, [{ ...envs[0], appliedHours: 4392 }]);
		expect(p.environments[0]).toMatchObject({ afterHours: 730, deletes: true, meetsEuAiAct: false });
	});

	it("has nothing to do when the period and the tables already agree, and something when the tables lag", () => {
		expect(previewLogRetention(183, 183, [{ ...envs[0], appliedHours: 4392 }]).changes).toBe(false);
		expect(previewLogRetention(183, 183, [{ ...envs[0], appliedHours: 730 }]).changes).toBe(true);
	});
});

describe("suggestsEuLogRetentionPreset", () => {
	const gap = [{ checks: [{ id: "logs.retained_six_months", status: "gap" }] }];
	const met = [{ checks: [{ id: "logs.retained_six_months", status: "met" }] }];
	it("suggests the preset to a provider or deployer whose check is a gap, and to no one else", () => {
		expect(suggestsEuLogRetentionPreset(["deployer"], gap)).toBe(true);
		expect(suggestsEuLogRetentionPreset(["provider"], gap)).toBe(true);
		expect(suggestsEuLogRetentionPreset(["importer"], gap)).toBe(false);
		expect(suggestsEuLogRetentionPreset([], gap)).toBe(false);
		expect(suggestsEuLogRetentionPreset(["deployer"], met)).toBe(false);
	});
});
