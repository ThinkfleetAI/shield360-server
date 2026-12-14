/**
 * @jest-environment node
 *
 * SHIELD: control status history — the daily snapshot writer (one row per
 * control, a day run twice replaced not doubled, one failing environment does
 * not stop the rest, nothing a person typed is kept), the two evidence windows
 * (presence checks over a trailing week, breach checks over the day alone),
 * retention, reading back
 * (scoped to one environment, days without a record are not recorded, never
 * met), the range rules and the CSV export's history columns.
 */
type Row = Record<string, any>;

const mockStore: { snapshots: Row[]; configs: Row[] } = { snapshots: [], configs: [] };
const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();
const matches = (row: Row, where: Row = {}) =>
	Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v && !(v.in as unknown[]).includes(row[k])) return false;
			if ("lt" in v && !(row[k] < v.lt)) return false;
			if ("gte" in v && !(row[k] >= v.gte)) return false;
			if ("lte" in v && !(row[k] <= v.lte)) return false;
			return true;
		}
		return v instanceof Date ? sameDay(row[k], v) : row[k] === v;
	});
const mockDb = {
	databaseConfig: { findMany: jest.fn(async () => mockStore.configs) },
	controlStatusSnapshot: {
		deleteMany: jest.fn(async ({ where }: { where: Row }) => {
			const before = mockStore.snapshots.length;
			mockStore.snapshots = mockStore.snapshots.filter((r) => !matches(r, where));
			return { count: before - mockStore.snapshots.length };
		}),
		createMany: jest.fn(async ({ data }: { data: Row[] }) => {
			mockStore.snapshots.push(...data.map((d, i) => ({ id: `s${mockStore.snapshots.length + i}`, createdAt: new Date(), ...d })));
			return { count: data.length };
		}),
		findMany: jest.fn(async ({ where }: { where: Row }) => mockStore.snapshots.filter((r) => matches(r, where)).sort((a, b) => a.day - b.day)),
		findFirst: jest.fn(async ({ where }: { where: Row }) => mockStore.snapshots.filter((r) => matches(r, where)).sort((a, b) => a.day - b.day)[0] ?? null),
	},
	$transaction: jest.fn(async (ops: Promise<unknown>[]) => {
		const out = [];
		for (const op of ops) out.push(await op);
		return out;
	}),
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/governance/controls/sources", () => ({
	...jest.requireActual("@/lib/platform/governance/controls/sources"),
	readControlEvidence: jest.fn(async () => ({ evidence: {}, unavailable: [] })),
}));

import {
	evaluateDay,
	pruneControlSnapshots,
	readControlHistory,
	readDayEvidence,
	runControlSnapshots,
	writeControlSnapshots,
	type SnapshotDeps,
} from "@/lib/platform/governance/controls/history";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { EVIDENCE_CHECK_IDS } from "@/lib/platform/governance/controls/types";
import {
	CHECK_WINDOWS,
	CONTROL_HISTORY_BREACH_WINDOW_DAYS,
	CONTROL_HISTORY_MAX_RANGE_DAYS,
	CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
	CONTROL_HISTORY_RETENTION_DAYS,
	FINDINGS_WINDOW,
	SOA_NOT_APPLICABLE_REASON,
	controlTimeline,
	historyRangeForPeriod,
	snapshotRows,
	summariseTimeline,
	validateHistoryRange,
} from "@/lib/platform/governance/controls/history-model";
import { buildControlsExport } from "@/lib/platform/governance/controls/evaluate";
import { controlsCsv } from "@/lib/platform/governance/controls/csv";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { counts, goodEvidence, goodSoaEntry } from "../../../../../../test-support/controls-evidence";

const DAY = new Date("2026-10-09T00:00:00.000Z");
const NOW = new Date("2026-10-10T00:35:00.000Z");
const CONTROLS = POLICY_PACKS.reduce((n, p) => n + p.controls.length, 0);

const SECRET_TEXT = "Ana Pereira ana@example.com =HYPERLINK(1)";
/** An environment with a gap (no audit records) and Statement of Applicability text naming a person. */
const evidenceWithText = () => ({
	...goodEvidence(),
	audit: { records: 0 },
	soa: {
		iso_42001: {
			"A.5.5": goodSoaEntry("A.5.5", { applicability: "not_applicable", justification: SECRET_TEXT, owner: SECRET_TEXT }),
			"A.6.2.8": goodSoaEntry("A.6.2.8", { owner: SECRET_TEXT, evidenceRef: "https://wiki.example.com/ana", reviewedBy: SECRET_TEXT }),
		},
	},
});

const deps = (fail: string[] = []): SnapshotDeps => ({
	evidence: jest.fn(async (tenantId: string) => {
		if (fail.includes(tenantId)) throw new Error("ClickHouse unreachable");
		return { evidence: evidenceWithText(), unavailable: [] };
	}),
});

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.snapshots = [];
	mockStore.configs = [{ id: "cfg_a" }, { id: "cfg_b" }, { id: "cfg_c" }];
});

describe("writing a day", () => {
	it("writes one row per framework control for the environment and day", async () => {
		const { controls } = await writeControlSnapshots("cfg_a", DAY, deps());
		expect(controls).toBe(CONTROLS);
		expect(mockStore.snapshots).toHaveLength(CONTROLS);
		expect(mockStore.snapshots.every((r) => r.databaseConfigId === "cfg_a" && sameDay(r.day, DAY) && r.presenceWindowDays === 7 && r.breachWindowDays === 1)).toBe(true);
	});

	it("replaces the day when it runs again, never doubling it, and leaves other days alone", async () => {
		const other = new Date("2026-10-08T00:00:00.000Z");
		await writeControlSnapshots("cfg_a", other, deps());
		await writeControlSnapshots("cfg_a", DAY, deps());
		await writeControlSnapshots("cfg_a", DAY, deps());
		expect(mockStore.snapshots.filter((r) => sameDay(r.day, DAY))).toHaveLength(CONTROLS);
		expect(mockStore.snapshots.filter((r) => sameDay(r.day, other))).toHaveLength(CONTROLS);
		const keys = mockStore.snapshots.map((r) => `${r.databaseConfigId}/${r.framework}/${r.controlId}/${r.day.toISOString()}`);
		expect(new Set(keys).size).toBe(keys.length);
	});

	it("reads the presence window and the breach window, both ending with the day", async () => {
		const read = deps();
		await writeControlSnapshots("cfg_a", new Date("2026-10-09T17:00:00.000Z"), read);
		expect(read.evidence).toHaveBeenCalledWith("cfg_a", DAY, CONTROL_HISTORY_PRESENCE_WINDOW_DAYS);
		expect(read.evidence).toHaveBeenCalledWith("cfg_a", DAY, CONTROL_HISTORY_BREACH_WINDOW_DAYS);
		expect(read.evidence).toHaveBeenCalledTimes(2);
	});

	it("turns a window into its UTC days ending with the day, read as at the day's last moment", async () => {
		const end = new Date("2026-10-09T23:59:59.999Z");
		await readDayEvidence("cfg_a", new Date("2026-10-09T17:00:00.000Z"), 7);
		expect(readControlEvidence).toHaveBeenLastCalledWith("cfg_a", "30d", end, { start: new Date("2026-10-03T00:00:00.000Z"), end });
		await readDayEvidence("cfg_a", DAY, 1);
		expect(readControlEvidence).toHaveBeenLastCalledWith("cfg_a", "30d", end, { start: DAY, end });
	});

	it("keeps status, counts and check ids only: no reason text, no Statement of Applicability field, no person", async () => {
		await writeControlSnapshots("cfg_a", DAY, deps());
		const allowed = ["id", "createdAt", "databaseConfigId", "day", "framework", "controlId", "status", "checksMet", "checksGap", "checksNoEvidence", "checksNotApplicable", "reasons", "presenceWindowDays", "breachWindowDays"];
		for (const row of mockStore.snapshots) expect(Object.keys(row).filter((k) => !allowed.includes(k))).toEqual([]);
		const stored = JSON.stringify(mockStore.snapshots);
		expect(stored).not.toContain("Ana");
		expect(stored).not.toContain("example.com");
		expect(stored).not.toContain("HYPERLINK");
		for (const row of mockStore.snapshots) for (const reason of row.reasons) expect(reason).toMatch(/^[a-z_]+\.[a-z_]+$/);
	});

	it("records an excluded control as not applicable with the Statement of Applicability code, and a gap with its check id", async () => {
		await writeControlSnapshots("cfg_a", DAY, deps());
		const excluded = mockStore.snapshots.find((r) => r.framework === "iso_42001" && r.controlId === "A.5.5")!;
		expect(excluded.status).toBe("not_applicable");
		expect(excluded.reasons).toEqual([SOA_NOT_APPLICABLE_REASON]);
		const gaps = mockStore.snapshots.filter((r) => r.status === "gap");
		expect(gaps.length).toBeGreaterThan(0);
		expect(gaps.some((r) => r.reasons.includes("audit.active"))).toBe(true);
		for (const r of gaps) expect(r.checksGap).toBeGreaterThan(0);
	});

	it("refuses an environment id that is not one", async () => {
		await expect(writeControlSnapshots("cfg a; DROP", DAY, deps())).rejects.toThrow();
		expect(mockStore.snapshots).toHaveLength(0);
	});
});

describe("the two windows", () => {
	const statusOf = (frameworks: ReturnType<typeof evaluateDay>, checkId: string) =>
		frameworks.flatMap((f) => f.controls.flatMap((c) => c.checks)).find((k) => k.id === checkId)?.status;

	it("classifies every check, with the named windows", () => {
		expect(Object.keys(CHECK_WINDOWS).sort()).toEqual([...EVIDENCE_CHECK_IDS].sort());
		expect(CONTROL_HISTORY_PRESENCE_WINDOW_DAYS).toBe(7);
		expect(CONTROL_HISTORY_BREACH_WINDOW_DAYS).toBe(1);
		expect(FINDINGS_WINDOW).toBe("breach");
		for (const id of ["audit.active", "evaluations.running", "alerting.configured", "retention.configured", "injection.detection", "data_protection.enabled"] as const) expect(CHECK_WINDOWS[id]).toBe("presence");
		for (const id of ["models.unapproved_use", "data_protection.violations", "injection.detections", "inventory.rejected_in_use", "inventory.review", "oversight.coding_agents", "provenance.recorded"] as const)
			expect(CHECK_WINDOWS[id]).toBe("breach");
	});

	it("does not mark a quiet day a gap when the trailing week had activity", () => {
		const presence = goodEvidence();
		const breach = { ...goodEvidence(), audit: { records: 0 }, evaluations: { configured: true, auto: true, byType: [] } };
		const frameworks = evaluateDay({ presence, breach });
		expect(statusOf(frameworks, "audit.active")).toBe("met");
		expect(statusOf(frameworks, "evaluations.running")).toBe("met");
	});

	it("still marks a presence gap when the whole trailing week was silent", () => {
		const silent = { ...goodEvidence(), audit: { records: 0 } };
		expect(statusOf(evaluateDay({ presence: silent, breach: silent }), "audit.active")).toBe("gap");
	});

	it("shows a breach on its own day only, not on the days after it", () => {
		const leak = { ...goodEvidence(), violations: { ...goodEvidence().violations, sensitive_data: counts({ total: 3, sentAnyway: 2, blocked: 1 }) } };
		// The day it happened: the breach window has it.
		expect(statusOf(evaluateDay({ presence: leak, breach: leak }), "data_protection.violations")).toBe("gap");
		// A later day: still inside the trailing week, but not in the day itself.
		expect(statusOf(evaluateDay({ presence: leak, breach: goodEvidence() }), "data_protection.violations")).toBe("met");
	});

	it("rolls up per-trace findings over the day alone", () => {
		const leak = { ...goodEvidence(), violations: { ...goodEvidence().violations, prompt_injection: counts({ total: 2, sentAnyway: 2 }) } };
		const rollups = (frameworks: ReturnType<typeof evaluateDay>) =>
			frameworks.flatMap((f) => f.controls.flatMap((c) => c.checks)).filter((k) => k.id === "findings.rollup" && k.counts.prompt_injection !== undefined);
		expect(rollups(evaluateDay({ presence: leak, breach: goodEvidence() })).every((k) => k.status !== "gap")).toBe(true);
		expect(rollups(evaluateDay({ presence: goodEvidence(), breach: leak })).some((k) => k.status === "gap")).toBe(true);
	});
});

describe("the daily run", () => {
	it("records the previous UTC day for every environment, and one failure does not stop the others", async () => {
		const result = await runControlSnapshots(NOW, deps(["cfg_b"]));
		expect(result.day).toBe("2026-10-09");
		expect(result).toMatchObject({ environments: 3, written: 2, failed: 1, controls: 2 * CONTROLS });
		expect(result.results.find((r) => r.databaseConfigId === "cfg_b")?.error).toMatch(/unreachable/);
		expect(new Set(mockStore.snapshots.map((r) => r.databaseConfigId))).toEqual(new Set(["cfg_a", "cfg_c"]));
		expect(mockStore.snapshots.every((r) => sameDay(r.day, DAY))).toBe(true);
	});

	it("goes on when a write fails for one environment", async () => {
		const createMany = mockDb.controlStatusSnapshot.createMany.getMockImplementation()!;
		mockDb.controlStatusSnapshot.createMany.mockImplementation(async (args: { data: Row[] }) => {
			if (args.data[0]?.databaseConfigId === "cfg_a") throw new Error("write failed");
			return createMany(args);
		});
		const result = await runControlSnapshots(NOW, deps());
		expect(result).toMatchObject({ written: 2, failed: 1 });
		mockDb.controlStatusSnapshot.createMany.mockImplementation(createMany);
	});

	it("is idempotent: running the same day twice leaves one copy", async () => {
		await runControlSnapshots(NOW, deps());
		await runControlSnapshots(new Date("2026-10-10T09:00:00.000Z"), deps());
		expect(mockStore.snapshots).toHaveLength(3 * CONTROLS);
	});

	it("deletes snapshots past the retention, and keeps those inside it", async () => {
		const keepDay = new Date(Date.UTC(2026, 9, 10) - CONTROL_HISTORY_RETENTION_DAYS * 86_400_000);
		const oldDay = new Date(keepDay.getTime() - 86_400_000);
		mockStore.snapshots = [
			{ databaseConfigId: "cfg_a", framework: "iso_42001", controlId: "A.2.2", day: oldDay, status: "met", reasons: [] },
			{ databaseConfigId: "cfg_a", framework: "iso_42001", controlId: "A.2.2", day: keepDay, status: "met", reasons: [] },
		];
		expect(await pruneControlSnapshots(NOW)).toBe(1);
		expect(mockStore.snapshots.map((r) => r.day)).toEqual([keepDay]);
		expect(CONTROL_HISTORY_RETENTION_DAYS).toBeGreaterThanOrEqual(3 * 365);
	});
});

describe("reading it back", () => {
	it("returns one environment's days only, and every control of the framework", async () => {
		await runControlSnapshots(NOW, deps());
		mockStore.snapshots.filter((r) => r.databaseConfigId === "cfg_b").forEach((r) => (r.status = "gap"));
		const [report] = await readControlHistory("cfg_a", ["iso_42001"], "2026-10-08", "2026-10-09");
		const pack = POLICY_PACKS.find((p) => p.framework === "iso_42001")!;
		expect(report.controls.map((c) => c.controlId)).toEqual(pack.controls.map((c) => c.control_id));
		expect(report.firstRecordedDay).toBe("2026-10-09");
		const control = report.controls.find((c) => c.controlId === "A.2.2")!;
		expect(control.days.map((d) => d.day)).toEqual(["2026-10-09"]);
		expect(control.summary).toMatchObject({ days: 2, recorded: 1, notRecorded: 1 });
		expect(mockDb.controlStatusSnapshot.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "cfg_a" }) }));
	});

	it("says nothing has been recorded yet for a new environment", async () => {
		const [report] = await readControlHistory("cfg_new", ["eu_ai_act"], "2026-10-01", "2026-10-09");
		expect(report.firstRecordedDay).toBeNull();
		expect(report.controls.every((c) => c.summary.recorded === 0 && c.summary.met === 0 && c.summary.metPercent === 0)).toBe(true);
	});
});

describe("timeline and summary", () => {
	it("shows a day without a record as not recorded, never met", () => {
		const timeline = controlTimeline("2026-10-01", "2026-10-04", [
			{ day: "2026-10-01", status: "met" },
			{ day: "2026-10-03", status: "gap" },
		]);
		expect(timeline.map((d) => d.status)).toEqual(["met", "not_recorded", "gap", "not_recorded"]);
		expect(summariseTimeline(timeline)).toEqual({
			days: 4,
			recorded: 2,
			notRecorded: 2,
			met: 1,
			gap: 1,
			noEvidence: 0,
			notApplicable: 0,
			metPercent: 25,
			firstGap: "2026-10-03",
			lastGap: "2026-10-03",
		});
	});

	it("names the first and last gap, and rounds the met share down", () => {
		const days = ["met", "gap", "met", "gap", "met", "met"].map((status, i) => ({ day: `2026-10-0${i + 1}`, status: status as "met" | "gap" }));
		const s = summariseTimeline(controlTimeline("2026-10-01", "2026-10-06", days));
		expect(s).toMatchObject({ met: 4, gap: 2, metPercent: 66, firstGap: "2026-10-02", lastGap: "2026-10-04" });
	});
});

describe("range rules", () => {
	const now = new Date("2026-10-10T12:00:00.000Z");
	it("accepts real days up to yesterday", () => {
		expect(validateHistoryRange("2026-07-12", "2026-10-09", now)).toEqual([null, { from: "2026-07-12", to: "2026-10-09" }]);
	});
	it.each([
		["", "2026-10-09", "from"],
		["2026-02-30", "2026-10-09", "from"],
		["2026-10-01", "yesterday", "to"],
		["2026-10-05", "2026-10-01", "range"],
		["2026-10-01", "2026-10-10", "range"],
		["2020-01-01", "2020-01-02", "range"],
	])("refuses from=%s to=%s (%s)", (from, to, err) => {
		expect(validateHistoryRange(from, to, now)[0]).toBe(err);
	});
	it("bounds the length", () => {
		const to = new Date("2026-10-09T00:00:00.000Z");
		const from = new Date(to.getTime() - CONTROL_HISTORY_MAX_RANGE_DAYS * 86_400_000);
		expect(validateHistoryRange(from.toISOString().slice(0, 10), "2026-10-09", now)[0]).toBe("range");
		const ok = new Date(to.getTime() - (CONTROL_HISTORY_MAX_RANGE_DAYS - 1) * 86_400_000);
		expect(validateHistoryRange(ok.toISOString().slice(0, 10), "2026-10-09", now)[0]).toBeNull();
	});
	it("turns a period into its days ending yesterday", () => {
		expect(historyRangeForPeriod("7d", now)).toEqual({ from: "2026-10-03", to: "2026-10-09" });
		expect(historyRangeForPeriod("90d", now)).toEqual({ from: "2026-07-12", to: "2026-10-09" });
	});
});

describe("export", () => {
	it("carries each control's summary and every day of the range in the CSV", () => {
		const report = buildControlsExport(goodEvidence(), "7d", "eu_ai_act", [], "cfg_a");
		const control = report.frameworks[0].controls[0];
		const csv = controlsCsv({
			...report,
			history: {
				from: "2026-10-01",
				to: "2026-10-03",
				firstRecordedDay: "2026-10-02",
				presenceWindowDays: 7,
				breachWindowDays: 1,
				retentionDays: CONTROL_HISTORY_RETENTION_DAYS,
				frameworks: [
					{
						framework: "eu_ai_act",
						from: "2026-10-01",
						to: "2026-10-03",
						firstRecordedDay: "2026-10-02",
						presenceWindowDays: 7,
				breachWindowDays: 1,
						retentionDays: CONTROL_HISTORY_RETENTION_DAYS,
						controls: [
							{
								controlId: control.controlId,
								summary: summariseTimeline(controlTimeline("2026-10-01", "2026-10-03", [{ day: "2026-10-02", status: "gap" }, { day: "2026-10-03", status: "met" }])),
								days: [
									{ day: "2026-10-02", status: "gap", checks: { met: 0, gap: 1, no_evidence: 0, not_applicable: 0 }, reasons: ["audit.active"] },
									{ day: "2026-10-03", status: "met", checks: { met: 1, gap: 0, no_evidence: 0, not_applicable: 0 }, reasons: [] },
								],
							},
						],
					},
				],
			},
		});
		const lines = csv.replace(/^﻿/, "").trim().split("\r\n");
		expect(lines[0].endsWith(",history_first_gap,history_last_gap,history_daily")).toBe(true);
		const row = lines.find((l) => l.startsWith(`eu_ai_act,${control.controlId},`))!;
		expect(row).toContain(",2026-10-01,2026-10-03,2,1,1,33,1,0,0,2026-10-02,2026-10-02,");
		expect(row).toContain("2026-10-01=not_recorded; 2026-10-02=gap; 2026-10-03=met");
	});

	it("builds rows from a report without any check reason text", () => {
		const report = buildControlsExport(evidenceWithText(), "30d", null, [], "cfg_a");
		expect(JSON.stringify(report)).toContain("Ana");
		expect(JSON.stringify(snapshotRows(report.frameworks))).not.toContain("Ana");
	});
});
