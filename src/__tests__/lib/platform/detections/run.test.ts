/**
 * @jest-environment node
 *
 * SHIELD: the detection scan — which due rules a run takes (per tenant and in
 * all), that each is claimed once, that one rule failing leaves the others
 * running and records its error, cooldowns and dedupe keys, and that what an
 * alert or risk carries is counts and dimensions, never who.
 */

type Row = Record<string, any>;

function fakeDb(rules: Row[]) {
	const states: Row[] = [];
	const risks: Row[] = [];
	const match = (row: Row, where: Row = {}): boolean =>
		Object.entries(where).every(([k, v]) => {
			if (k === "OR") return (v as Row[]).some((w) => match(row, w));
			if (v && typeof v === "object" && !(v instanceof Date)) {
				if ("in" in v) return (v.in as unknown[]).includes(row[k]);
				if ("lte" in v) return row[k] !== null && row[k] <= v.lte;
				if ("lt" in v) return row[k] < v.lt;
				if ("not" in v) return row[k] !== v.not;
			}
			if (v instanceof Date) return row[k] instanceof Date && row[k].getTime() === v.getTime();
			return row[k] === v;
		});
	return {
		rules,
		states,
		risks,
		detectionRule: {
			findMany: jest.fn(async ({ where, take }: Row) => rules.filter((r) => match(r, where)).slice(0, take)),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const hit = rules.filter((r) => match(r, where));
				for (const r of hit) {
					for (const [k, v] of Object.entries(data as Row)) r[k] = v && typeof v === "object" && "increment" in v ? (r[k] || 0) + v.increment : v;
				}
				return { count: hit.length };
			}),
		},
		detectionGroupState: {
			findMany: jest.fn(async ({ where }: Row) => states.filter((s) => s.ruleId === where.ruleId && where.groupKey.in.includes(s.groupKey))),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const { ruleId, groupKey } = where.ruleId_groupKey;
				const row = states.find((s) => s.ruleId === ruleId && s.groupKey === groupKey);
				if (row) return Object.assign(row, { ...update, matches: row.matches + 1 });
				states.push({ ...create });
				return create;
			}),
			deleteMany: jest.fn(async () => ({ count: 0 })),
		},
		aiRisk: {
			findMany: jest.fn(async ({ where }: Row) => risks.filter((r) => r.databaseConfigId === where.databaseConfigId && r.autoKey === where.autoKey)),
			createMany: jest.fn(async ({ data }: Row) => {
				for (const d of data) risks.push({ id: `risk${risks.length + 1}`, closedAt: null, acceptanceExpiresAt: null, ...d });
				return { count: data.length };
			}),
			updateMany: jest.fn(async () => ({ count: 1 })),
		},
	};
}

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ data: [], err: null })),
	connectorDataCollector: jest.fn(async () => ({ data: [], err: null })),
	intelligenceDataCollector: jest.fn(async () => ({ data: [], err: null })),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import {
	MAX_ALERTS_PER_RULE,
	MAX_RULES_PER_TENANT_PER_RUN,
	RUN_TIME_BUDGET_MS,
	groupHash,
	liveReader,
	pickDue,
	runDetectionScan,
	storableError,
	upsertDetectionRisk,
	type DetectionRunDeps,
} from "@/lib/platform/detections/run";
import type { DetectionReader } from "@/lib/platform/detections/evaluate";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { signalByKey } from "@/lib/platform/detections/signals";

const NOW = new Date("2026-10-01T12:00:00.000Z");

const DEF = {
	kind: "threshold",
	signal: "guard_decisions",
	filters: [],
	aggregate: { fn: "count" },
	groupBy: "person",
	comparator: "gt",
	value: 20,
	windowMinutes: 60,
};

let n = 0;
function rule(over: Row = {}): Row {
	n += 1;
	return {
		id: `rule${n}`,
		organisationId: "org_a",
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: `Rule ${n}`,
		kind: "threshold",
		severity: "warning",
		enabled: true,
		definition: DEF,
		actions: { alert: true, risk: { enabled: false, category: "other" }, investigate: false },
		cooldownMinutes: 60,
		scheduleMinutes: 15,
		version: 1,
		nextRunAt: new Date(NOW.getTime() - 60_000),
		lastError: null,
		consecutiveErrors: 0,
		...over,
	};
}

/** A reader whose bucketed query answers these groups for every rule. */
function deps(groups: Record<string, number>, over: Partial<DetectionRunDeps> = {}) {
	const reader: DetectionReader = {
		query: jest.fn(async () => Object.entries(groups).map(([g, v]) => ({ g, b: 0, v, n: v, first_ms: NOW.getTime() - 1800_000, last_ms: NOW.getTime() - 60_000 }))),
		events: jest.fn(async () => []),
		prices: jest.fn(async () => []),
	};
	return { reader, emit: jest.fn(async () => undefined), risk: jest.fn(async () => undefined), clock: () => 0, ...over } as DetectionRunDeps & { emit: jest.Mock; risk: jest.Mock };
}

beforeEach(() => {
	n = 0;
	jest.clearAllMocks();
});

describe("which rules a run takes", () => {
	it("caps each tenant and the run, oldest due first", () => {
		const due = [...Array.from({ length: 30 }, () => ({ databaseConfigId: "cfg_a" })), { databaseConfigId: "cfg_b" }];
		const picked = pickDue(due);
		expect(picked.filter((r) => r.databaseConfigId === "cfg_a")).toHaveLength(MAX_RULES_PER_TENANT_PER_RUN);
		expect(picked.filter((r) => r.databaseConfigId === "cfg_b")).toHaveLength(1);
		expect(pickDue(due, 5, 3)).toHaveLength(3);
	});

	it("runs only enabled rules that are due, and moves each one's next run on", async () => {
		const rules = [rule(), rule({ enabled: false }), rule({ nextRunAt: new Date(NOW.getTime() + 60_000) }), rule({ nextRunAt: null })];
		mockHolder.db = fakeDb(rules);
		const result = await runDetectionScan(NOW, deps({}));
		expect(result.evaluated).toBe(2);
		expect(rules[0]).toMatchObject({ lastRunAt: NOW, nextRunAt: new Date(NOW.getTime() + 15 * 60_000) });
		expect(rules[3].lastRunAt).toEqual(NOW);
		expect(rules[1].lastRunAt).toBeUndefined();
	});

	it("leaves a rule another worker claimed first", async () => {
		const rules = [rule()];
		const db = fakeDb(rules);
		mockHolder.db = db;
		db.detectionRule.updateMany.mockResolvedValueOnce({ count: 0 });
		const d = deps({ ann: 30 });
		const result = await runDetectionScan(NOW, d);
		expect(result.evaluated).toBe(0);
		expect(d.emit).not.toHaveBeenCalled();
	});

	it("stops starting rules when the run's time is up", async () => {
		mockHolder.db = fakeDb([rule(), rule()]);
		let t = 0;
		const result = await runDetectionScan(NOW, deps({}, { clock: () => (t += RUN_TIME_BUDGET_MS) }));
		expect(result.evaluated).toBe(0);
		expect(result.skipped).toBe(2);
	});
});

describe("errors", () => {
	it("records a failing rule's error and runs the others", async () => {
		const rules = [rule(), rule(), rule({ definition: { kind: "threshold", signal: "nope" } })];
		mockHolder.db = fakeDb(rules);
		const d = deps({ ann: 30 });
		(d.reader.query as jest.Mock).mockRejectedValueOnce(new Error("Code: 241. Memory limit (for query) exceeded: 'secret-ish value'\nstack"));
		const result = await runDetectionScan(NOW, d);
		expect(result.failed).toBe(2);
		expect(result.evaluated).toBe(3);
		expect(rules[0]).toMatchObject({ lastError: "Code: 241. Memory limit (for query) exceeded: '…'", consecutiveErrors: 1, lastErrorAt: NOW });
		expect(rules[1]).toMatchObject({ lastError: null, lastMatchCount: 1, lastMatchAt: NOW });
		expect(rules[2].lastError).toMatch(/no longer valid/);
		expect(d.emit).toHaveBeenCalledTimes(1);
	});

	it("stores errors without quoted values, and a missing table as no data", () => {
		expect(storableError(new Error("Table shield360_guard_events doesn't exist (UNKNOWN_TABLE)"))).toMatch(/nothing has reported/);
		expect(storableError(new Error("x".repeat(400))).length).toBe(300);
	});
});

describe("alerts", () => {
	it("raises one alert per group, deduplicated by rule, group and window, naming nobody in its words", async () => {
		const rules = [rule({ actions: { alert: true, risk: { enabled: false, category: "other" }, investigate: true } })];
		mockHolder.db = fakeDb(rules);
		const d = deps({ "ann@example.com": 30 });
		await runDetectionScan(NOW, d);
		expect(d.emit).toHaveBeenCalledTimes(1);
		const alert = d.emit.mock.calls[0][0];
		const hash = groupHash("rule1", "ann@example.com");
		expect(alert).toMatchObject({
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			kind: "detection.match",
			severity: "warning",
			link: "/rule-engine/detections/rule1",
			dedupeKey: `detection:rule1:${hash}:${Math.floor(NOW.getTime() / 3600_000)}`,
		});
		// Who matched travels only in structured attributes, for the analyst to pseudonymise.
		expect(alert.attributes).toMatchObject({ ruleId: "rule1", detectionKind: "threshold", value: 30, threshold: 20, groupKey: hash, subjectType: "person", subject: "ann@example.com", investigate: true });
		expect(alert.title).toBe("Rule 1 for one person (30 events)");
		for (const text of [alert.title, alert.body, alert.dedupeKey, alert.link]) {
			expect(text).not.toContain("ann");
			expect(text).not.toContain("example.com");
		}
	});

	it("never puts a subject value in a title or body, whatever the kind", async () => {
		const subjects = { person: "Ann Example", machine: "ANNS-MACBOOK", model: "gpt-secret-model" } as const;
		for (const [groupBy, value] of Object.entries(subjects)) {
			mockHolder.db = fakeDb([rule({ definition: { ...DEF, signal: groupBy === "model" ? "usage" : "guard_decisions", groupBy } })]);
			const d = deps({ [value]: 30 });
			await runDetectionScan(NOW, d);
			const alert = d.emit.mock.calls[0][0];
			expect(alert.attributes.subject).toBe(value);
			expect(alert.attributes.subjectType).toBe(groupBy);
			expect(`${alert.title} ${alert.body}`).not.toContain(value);
		}
	});

	it("carries the subject of any dimension, and omits investigate unless asked", async () => {
		mockHolder.db = fakeDb([rule({ definition: { ...DEF, signal: "usage", groupBy: "model" } })]);
		const d = deps({ "gpt-5": 30 });
		await runDetectionScan(NOW, d);
		const { attributes } = d.emit.mock.calls[0][0];
		expect(attributes).toMatchObject({ subjectType: "model", subject: "gpt-5" });
		expect(attributes.investigate).toBeUndefined();
	});

	it("holds a group in its cooldown, and lets it fire again after", async () => {
		const rules = [rule({ cooldownMinutes: 60 })];
		const db = fakeDb(rules);
		mockHolder.db = db;
		const d = deps({ ann: 30, bob: 40 });
		await runDetectionScan(NOW, d);
		expect(d.emit).toHaveBeenCalledTimes(2);
		expect(db.states).toHaveLength(2);
		expect(db.states.every((s) => s.groupKey.length === 24 && !s.groupKey.includes("ann"))).toBe(true);

		rules[0].nextRunAt = NOW;
		const later = new Date(NOW.getTime() + 30 * 60_000);
		const again = await runDetectionScan(later, d);
		expect(again.suppressed).toBe(2);
		expect(d.emit).toHaveBeenCalledTimes(2);

		rules[0].nextRunAt = later;
		await runDetectionScan(new Date(NOW.getTime() + 61 * 60_000), d);
		expect(d.emit).toHaveBeenCalledTimes(4);
	});

	it("raises at most MAX_ALERTS_PER_RULE, worst first", async () => {
		mockHolder.db = fakeDb([rule()]);
		const groups = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`p${i}`, 100 + i]));
		const d = deps(groups);
		const result = await runDetectionScan(NOW, d);
		expect(d.emit).toHaveBeenCalledTimes(MAX_ALERTS_PER_RULE);
		expect(d.emit.mock.calls[0][0].attributes.value).toBe(114);
		expect(result.suppressed).toBe(5);
	});

	it("opens a risk when the rule asks, keyed by rule and group", async () => {
		mockHolder.db = fakeDb([rule({ severity: "critical", actions: { alert: false, risk: { enabled: true, category: "data_leakage" }, investigate: false } })]);
		const d = deps({ ann: 30 });
		await runDetectionScan(NOW, d);
		expect(d.emit).not.toHaveBeenCalled();
		const [config, candidate] = d.risk.mock.calls[0];
		expect(config).toBe("cfg_a");
		expect(candidate).toMatchObject({ autoKey: `detection:rule1:${groupHash("rule1", "ann")}`, source: "detection", category: "data_leakage", impact: 4 });
		expect(JSON.stringify(candidate)).not.toContain("ann");
	});
});

describe("risks", () => {
	it("creates once, then refreshes", async () => {
		const db = fakeDb([]);
		mockHolder.db = db;
		const candidate = { autoKey: "detection:r:h", source: "detection" as const, title: "T", description: "D", category: "other" as const, likelihood: 2, impact: 3, assetKeys: [], evidence: { count: 1, unit: "events" as const, first: null, last: null, link: "/x", facts: {} }, evidenceLastAt: NOW };
		await upsertDetectionRisk("cfg_a", candidate);
		await upsertDetectionRisk("cfg_a", candidate);
		expect(db.risks).toHaveLength(1);
		expect(db.aiRisk.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: "cfg_a", status: { in: ["open", "treating"] } }) }));
	});
});

describe("live reader", () => {
	it("refuses to run a shared-table query without the tenant's predicate", async () => {
		const guard = signalByKey("guard_decisions")!;
		await expect(liveReader.query("SELECT 1 FROM shield360_guard_events", guard, "cfg_a")).rejects.toThrow("tenant filter");
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
		await liveReader.query("SELECT 1 FROM shield360_guard_events WHERE database_config_id = 'cfg_a'", guard, "cfg_a");
		expect(intelligenceDataCollector).toHaveBeenCalledWith(expect.anything(), "query", "cfg_a");
	});
});
