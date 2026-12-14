/**
 * @jest-environment node
 *
 * The behavior engine's scheduled run with fake tenants: the window it
 * catches up (bounded), what it reads (windowed, tenant-filtered, within the
 * query budget), what it writes (nothing when spans or logs fail), tenant
 * isolation, the Security gate, the per-organisation switch, overload and
 * time budgets, a judged spike linked to the flag change before it, alerts
 * deduplicated through the pipeline, and new log patterns.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { RUN_LIMITS, judge, processWindow, resetBehaviorRunState, runBehaviorForAll, spanSeries, type BehaviorDeps, type BehaviorTenant } from "@/lib/behavior/run";
import { MissingTable, type TenantIO } from "@/lib/behavior/io";
import { BUCKET_MS, DEFAULT_BEHAVIOR_SETTINGS, SENSITIVITY_Z, type BehaviorSettingsView } from "@/lib/behavior/shared";
import { SERIES_TABLE, TEMPLATES_TABLE } from "@/lib/behavior/schema";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { templateHash, normalizeLogTemplate } from "@/lib/behavior/templates";
import type { FindingPlan } from "@/lib/behavior/findings";

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
// 12:05 UTC: the last complete bucket (after the 2-minute lag) is 11:50–12:00.
const NOW = Date.UTC(2026, 9, 28, 12, 5, 0);
const LATEST = Date.UTC(2026, 9, 28, 11, 50, 0);
const TO = LATEST + BUCKET_MS;

type Row = Record<string, unknown>;
type Scenario = {
	lastTick?: number;
	spans?: Row[];
	logs?: Row[];
	samples?: Row[];
	history?: Row[];
	knownTemplates?: Row[];
	failSpans?: Error;
	failHistory?: Error;
	missingTables?: boolean;
	noSpanTable?: boolean;
};

const tenants: BehaviorTenant[] = [
	{ id: "cfg_a", projectId: "proj_a", organisationId: "org_a" },
	{ id: "cfg_b", projectId: "proj_b", organisationId: "org_b" },
];

/** Points every bucket for `days` before LATEST. */
function points(days: number, value: (at: number) => number): [number, number][] {
	const out: [number, number][] = [];
	for (let at = LATEST - days * DAY; at < LATEST; at += BUCKET_MS) out.push([at / 1000, value(at)]);
	return out;
}

function makeIO(tenantId: string, scenario: Scenario, log: { tenantId: string; sql: string; params?: Record<string, unknown> }[], inserts: { tenantId: string; table: string; rows: Row[] }[]): TenantIO {
	let made = 0;
	const read = async (sql: string, params?: Record<string, unknown>, options?: { missingTable?: string }) => {
		made++;
		log.push({ tenantId, sql, params });
		if (sql.includes("max(bucket_start)")) return [{ last: scenario.lastTick ?? (LATEST - BUCKET_MS) / 1000 }];
		if (sql.includes("FROM otel_traces")) {
			if (scenario.failSpans) throw scenario.failSpans;
			// The live IO's behaviour for a table that is not there.
			if (scenario.noSpanTable) {
				if (options?.missingTable === "throw") throw new MissingTable();
				return [];
			}
			return scenario.spans ?? [];
		}
		if (sql.includes("count() AS total")) return scenario.logs ?? [];
		if (sql.includes("substring(Body")) return scenario.samples ?? [];
		if (sql.includes("groupArray((toUnixTimestamp")) {
			if (scenario.failHistory) throw scenario.failHistory;
			return scenario.history ?? [];
		}
		if (sql.includes("AS release")) return [];
		if (sql.includes("template_hash IN")) return scenario.knownTemplates ?? [];
		return [];
	};
	return {
		read,
		readCollector: async (sql, params) => {
			if (!sql.includes(tenantPredicate(tenantId))) throw new Error("missing tenant filter");
			return read(sql, params);
		},
		insert: async (table, rows) => {
			if (scenario.missingTables) return "missing";
			inserts.push({ tenantId, table, rows });
			return "ok";
		},
		queries: () => made,
	};
}

function harness(scenarios: Record<string, Scenario>, opts: { settings?: Partial<BehaviorSettingsView>; disabled?: string[]; security?: boolean; noObservability?: string[]; clock?: () => number; tenantList?: BehaviorTenant[] } = {}) {
	const log: { tenantId: string; sql: string; params?: Record<string, unknown> }[] = [];
	const inserts: { tenantId: string; table: string; rows: Row[] }[] = [];
	const plans: { place: Record<string, string>; plan: FindingPlan }[] = [];
	const emits: Record<string, unknown>[] = [];
	const deps: BehaviorDeps = {
		tenants: async () => opts.tenantList ?? tenants.filter((t) => t.id in scenarios),
		settings: async (ids) => new Map(ids.map((id) => [id, { ...DEFAULT_BEHAVIOR_SETTINGS, alertMinSeverity: "warning", ...opts.settings, enabled: !(opts.disabled ?? []).includes(id) }])),
		allowsModule: jest.fn(async (_org: string, module: string) => (module === "security" ? (opts.security ?? false) : !(opts.noObservability ?? []).includes(_org))),
		io: async (tenantId) => makeIO(tenantId, scenarios[tenantId] ?? { lastTick: LATEST / 1000 }, log, inserts),
		changes: jest.fn(async (tenant: BehaviorTenant) => (tenant.id === "cfg_a" ? [{ kind: "flag" as const, label: "checkout-v2 enabled", at: LATEST - 3 * 60_000, entity: "checkout" }] : [])),
		stored: jest.fn(async () => []),
		apply: jest.fn(async (place, plan) => {
			plans.push({ place, plan });
			return new Map([...plan.create, ...plan.refresh, ...plan.reopen].map((d, i) => [d.key, `finding_${place.databaseConfigId}_${i}`]));
		}),
		markAlerted: jest.fn(async () => undefined),
		emit: jest.fn(async (input) => {
			emits.push(input as unknown as Record<string, unknown>);
		}),
		clock: opts.clock ?? (() => NOW),
	};
	return { deps, log, inserts, plans, emits };
}

/** Three days of calm checkout traffic: 100 requests and 1% errors per bucket, every bucket processed. */
function calmHistory(): Row[] {
	return [
		{ signal: "request_rate", entity: "checkout", dimension: "", points: points(3, () => 100) },
		{ signal: "error_rate", entity: "checkout", dimension: "", points: points(3, (at) => 0.01 + ((at / BUCKET_MS) % 3) * 0.001) },
		{ signal: "_tick", entity: "", dimension: "", points: points(3, () => 1) },
		{ signal: "_tick", entity: "", dimension: "spans", points: points(3, () => 1) },
		{ signal: "_tick", entity: "", dimension: "logs", points: points(3, () => 1) },
	];
}

const spansAt = (at: number, requests: number, errors: number) => ({ bucket: at / 1000, entity: "checkout", requests, errors, latency_ns: [120e6, 300e6], tokens: 0, cost: 0, releases: ["1.4.2"] });

beforeEach(() => {
	resetBehaviorRunState();
	jest.clearAllMocks();
});

describe("the window", () => {
	it("catches up at most an hour, starts with one bucket and is idle when caught up", () => {
		expect(processWindow((LATEST - 5 * DAY) / 1000, NOW)).toEqual({ from: TO - RUN_LIMITS.maxCatchupBuckets * BUCKET_MS, to: TO, buckets: RUN_LIMITS.maxCatchupBuckets });
		expect(processWindow(0, NOW)).toEqual({ from: LATEST, to: TO, buckets: 1 });
		expect(processWindow(LATEST / 1000, NOW).buckets).toBe(0);
		expect(processWindow((LATEST - 2 * BUCKET_MS) / 1000, NOW).buckets).toBe(2);
	});
});

describe("a run", () => {
	it("finds a spike in error rate, links it to the flag turned on before it and alerts once", async () => {
		const { deps, plans, emits, inserts, log } = harness({ cfg_a: { spans: [spansAt(LATEST, 100, 40)], history: calmHistory() } });
		const summary = await runBehaviorForAll(deps);
		expect(summary).toMatchObject({ tenants: 1, processed: 1, alerts: 1 });

		const [{ place, plan }] = plans;
		expect(place).toEqual({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" });
		const spike = plan.create.find((d) => d.signal === "error_rate")!;
		expect(spike).toMatchObject({ kind: "spike", severity: "critical", entity: "checkout", value: 0.4 });
		expect(spike.evidence.correlatedChange).toMatchObject({ kind: "flag", label: "checkout-v2 enabled", minutesBefore: 3, sameEntity: true });
		expect(spike.evidence.baselineKind).toBe("hourly");

		expect(emits).toHaveLength(1);
		expect(emits[0]).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", kind: "behavior.finding", severity: "critical", dedupeWindowMinutes: 60 });
		expect(String(emits[0].dedupeKey)).toMatch(/^behavior:cfg_a:spike:error_rate:checkout/);
		expect(String(emits[0].title)).toContain("checkout");
		expect(String(emits[0].body)).toContain("checkout-v2 enabled");
		expect(deps.markAlerted).toHaveBeenCalledWith("cfg_a", expect.any(String), "critical", expect.any(Date));

		// Written: the bucket's series rows and its tick, in the tenant's own table.
		const series = inserts.find((i) => i.table === SERIES_TABLE)!;
		expect(series.tenantId).toBe("cfg_a");
		expect(series.rows).toEqual(expect.arrayContaining([expect.objectContaining({ signal: "_tick", bucket_start: "2026-10-28 11:50:00" }), expect.objectContaining({ signal: "_release", dimension: "1.4.2" })]));
		// Raw reads are bound to the window.
		const spanRead = log.find((l) => l.sql.includes("FROM otel_traces"))!;
		expect(spanRead.params).toMatchObject({ from: LATEST, to: TO });
		expect(spanRead.sql).toMatch(/LIMIT \{limit:UInt32\}/);
		// Within the query budget.
		expect(log.length).toBeLessThanOrEqual(12);
	});

	it("never judges an app still warming up", async () => {
		const young = calmHistory().map((r) => ({ ...r, points: (r.points as [number, number][]).slice(-30) }));
		const { deps, plans, emits } = harness({ cfg_a: { spans: [spansAt(LATEST, 100, 40)], history: young } });
		await runBehaviorForAll(deps);
		expect(plans[0].plan.create).toEqual([]);
		expect(emits).toEqual([]);
	});

	it("reads a silent app as zero and reports the drop", async () => {
		const { deps, plans } = harness({ cfg_a: { spans: [], history: calmHistory() } });
		await runBehaviorForAll(deps);
		expect(plans[0].plan.create).toEqual([expect.objectContaining({ kind: "drop", signal: "request_rate", value: 0, severity: "critical" })]);
	});

	it("writes nothing and judges nothing when spans cannot be read, so a gap is never silence", async () => {
		const { deps, inserts, plans } = harness({ cfg_a: { failSpans: new Error("ClickHouse read failed"), history: calmHistory() } });
		const summary = await runBehaviorForAll(deps);
		expect(summary.skippedTenants).toBe(1);
		expect(inserts).toEqual([]);
		expect(plans).toEqual([]);
	});

	it("skips an overloaded tenant, logs it, and carries on with the next", async () => {
		const { deps, plans } = harness({
			cfg_a: { failSpans: new Error("overload: TOO_MANY_ROWS") },
			cfg_b: { spans: [], history: [] },
		});
		const summary = await runBehaviorForAll(deps);
		expect(summary).toMatchObject({ tenants: 2, processed: 1, skippedTenants: 1 });
		expect(plans.map((p) => p.place.databaseConfigId)).toEqual(["cfg_b"]);
		const { consoleLog } = jest.requireMock("@/utils/log");
		expect(consoleLog).toHaveBeenCalledWith(expect.stringMatching(/skipped cfg_a this run \(overload\)/));
	});

	it("keeps each tenant to its own reads, writes, findings and alerts", async () => {
		const { deps, log, inserts, plans, emits } = harness(
			{ cfg_a: { spans: [spansAt(LATEST, 100, 40)], history: calmHistory() }, cfg_b: { spans: [], history: [] } },
			{ security: true }
		);
		await runBehaviorForAll(deps);
		for (const entry of log.filter((l) => l.sql.includes("shield360_rasp"))) {
			expect(entry.sql).toContain(tenantPredicate(entry.tenantId));
			expect(entry.sql).not.toContain(tenantPredicate(entry.tenantId === "cfg_a" ? "cfg_b" : "cfg_a"));
		}
		expect(new Set(inserts.map((i) => i.tenantId))).toEqual(new Set(["cfg_a", "cfg_b"]));
		expect(plans.find((p) => p.place.databaseConfigId === "cfg_b")!.plan.create).toEqual([]);
		expect(emits.every((e) => e.databaseConfigId === "cfg_a")).toBe(true);
		expect(deps.changes).toHaveBeenCalledWith(tenants[0], expect.any(Date), expect.any(Date));
		expect(deps.changes).not.toHaveBeenCalledWith(tenants[1], expect.anything(), expect.anything());
	});

	it("reads runtime protection and IAST only where the organisation holds Security", async () => {
		let h = harness({ cfg_a: { spans: [], history: [] } }, { security: false });
		await runBehaviorForAll(h.deps);
		expect(h.log.some((l) => l.sql.includes("shield360_rasp"))).toBe(false);
		resetBehaviorRunState();
		h = harness({ cfg_a: { spans: [], history: [] } }, { security: true });
		await runBehaviorForAll(h.deps);
		expect(h.log.filter((l) => l.sql.includes("shield360_rasp")).length).toBe(2);
	});

	it("skips organisations that turned the engine off", async () => {
		const { deps, log } = harness({ cfg_a: { spans: [] }, cfg_b: { spans: [] } }, { disabled: ["org_a"] });
		const summary = await runBehaviorForAll(deps);
		expect(summary.disabledOrganisations).toBe(1);
		expect(new Set(log.map((l) => l.tenantId))).toEqual(new Set(["cfg_b"]));
	});

	it("stops starting tenants when the run is out of time", async () => {
		let t = NOW;
		const { deps, log } = harness({ cfg_a: { spans: [] }, cfg_b: { spans: [] } }, { clock: () => (t += RUN_LIMITS.timeBudgetMs) });
		const summary = await runBehaviorForAll(deps);
		expect(summary.outOfTime).toBe(true);
		expect(new Set(log.map((l) => l.tenantId)).size).toBeLessThan(2);
	});

	it("runs once per process at a time", async () => {
		const { deps } = harness({ cfg_a: { spans: [] } });
		const [first, second] = await Promise.all([runBehaviorForAll(deps), runBehaviorForAll(deps)]);
		expect([first.skipped, second.skipped]).toContain("running");
	});

	it("leaves a database without the engine's tables alone for a while", async () => {
		const { deps, log } = harness({ cfg_a: { missingTables: true, spans: [] } });
		expect((await runBehaviorForAll(deps)).skippedTenants).toBe(1);
		const reads = log.length;
		await runBehaviorForAll(deps);
		expect(log.length).toBe(reads);
	});

	it("does nothing for a tenant already caught up", async () => {
		const { deps, inserts } = harness({ cfg_a: { lastTick: LATEST / 1000 } });
		const summary = await runBehaviorForAll(deps);
		expect(summary.idle).toBe(1);
		expect(inserts).toEqual([]);
	});

	it("reports a new error log pattern past warm-up, storing only the masked template", async () => {
		const body = "Payment 4411 failed for ana.lima@acme.test after 3021ms";
		const template = normalizeLogTemplate(body);
		const { deps, plans, inserts } = harness({
			cfg_a: {
				spans: [],
				history: [],
				samples: [
					{ entity: "checkout", body },
					{ entity: "checkout", body: "Payment 87 failed for bob@acme.test after 12ms" },
				],
				knownTemplates: [{ entity: "checkout", hash: "", oldest: (LATEST - 3 * DAY) / 1000 }],
			},
		});
		await runBehaviorForAll(deps);
		const found = plans[0].plan.create.find((d) => d.kind === "new_pattern")!;
		expect(found).toMatchObject({ signal: "log_pattern", entity: "checkout", dimension: templateHash("checkout", template), value: 2 });
		expect(found.evidence.template).toBe(template);
		const stored = inserts.find((i) => i.table === TEMPLATES_TABLE)!;
		expect(JSON.stringify(stored.rows)).not.toMatch(/ana\.lima|bob@|4411/);
		expect(JSON.stringify(plans)).not.toMatch(/ana\.lima|bob@/);
	});

	it("does not report patterns of an app whose logs are still warming up", async () => {
		const { deps, plans } = harness({
			cfg_a: { spans: [], history: [], samples: [{ entity: "checkout", body: "boom 1" }, { entity: "checkout", body: "boom 2" }], knownTemplates: [] },
		});
		await runBehaviorForAll(deps);
		expect(plans[0].plan.create).toEqual([]);
	});
});

describe("review fixes", () => {
	it("does not read an app past the per-bucket row cap as a drop", async () => {
		// The bucket hit the cap: 200 busier apps, checkout (still sending) is not among them.
		const busy = Array.from({ length: 200 }, (_, i) => ({ ...spansAt(LATEST, 1000, 0), entity: `busy-${i}` }));
		const { deps, plans, inserts } = harness({ cfg_a: { spans: busy, history: calmHistory() } });
		await runBehaviorForAll(deps);
		expect(plans[0].plan.create.filter((d) => d.entity === "checkout")).toEqual([]);
		const ticks = inserts[0].rows.filter((r) => r.signal === "_tick").map((r) => r.dimension);
		expect(ticks).toContain("");
		expect(ticks).not.toContain("spans");
	});

	it("treats a missing raw table as unknown, not silence", async () => {
		const { deps, plans, inserts } = harness({ cfg_a: { noSpanTable: true, history: calmHistory() } });
		await runBehaviorForAll(deps);
		expect(plans[0].plan.create).toEqual([]);
		expect(inserts[0].rows.some((r) => r.signal === "_tick" && r.dimension === "spans")).toBe(false);
	});

	it("advances the next run past the batch the last one reached", async () => {
		const many = Array.from({ length: 1000 }, (_, i) => ({ id: `cfg_${String(i).padStart(4, "0")}`, projectId: "p", organisationId: "org_a" }));
		const { deps, log } = harness({}, { tenantList: many });
		await runBehaviorForAll(deps);
		const first = log.map((l) => l.tenantId);
		await runBehaviorForAll(deps);
		const second = log.map((l) => l.tenantId).slice(first.length);
		expect(new Set(first).size).toBe(RUN_LIMITS.tenantsPerRun);
		expect(second.filter((id) => first.includes(id))).toEqual([]);
	});

	it("leaves out organisations without Observability entirely", async () => {
		const { deps, log, emits } = harness({ cfg_a: { spans: [spansAt(LATEST, 100, 40)], history: calmHistory() }, cfg_b: { spans: [] } }, { noObservability: ["org_a"] });
		const summary = await runBehaviorForAll(deps);
		expect(summary.skippedOrganisationModules).toBe(1);
		expect(new Set(log.map((l) => l.tenantId))).toEqual(new Set(["cfg_b"]));
		expect(emits).toEqual([]);
	});

	it("marks a series judged only when it was measured now, so quiet without a measurement is not recovery", () => {
		const history = new Map();
		const past = Array.from({ length: 300 }, (_, i) => ({ at: LATEST - (i + 1) * BUCKET_MS, value: 0.01 }));
		history.set("error_rate\u0000checkout\u0000", { signal: "error_rate", entity: "checkout", dimension: "", points: past });
		history.set("request_rate\u0000checkout\u0000", { signal: "request_rate", entity: "checkout", dimension: "", points: past.map((p) => ({ ...p, value: 100 })) });
		const { judged } = judge({ history, ticks: {}, target: LATEST, z: SENSITIVITY_Z.normal, horizonMinutes: 60, security: false });
		expect(judged.has("error_rate\u0000checkout\u0000")).toBe(false);
		expect(judged.has("error_rate")).toBe(false);
	});
});

describe("judging", () => {
	it("predicts an error rate climbing toward its ceiling", () => {
		const history = new Map();
		const base: [number, number][] = [];
		for (let at = LATEST - 2 * DAY; at <= LATEST - 12 * BUCKET_MS; at += BUCKET_MS) base.push([at, 0.01]);
		const climb = Array.from({ length: 12 }, (_, i) => [LATEST - (11 - i) * BUCKET_MS, 0.012 + 0.0025 * i] as [number, number]);
		history.set("error_rate\u0000checkout\u0000", { signal: "error_rate", entity: "checkout", dimension: "", points: [...base, ...climb].map(([at, value]) => ({ at, value })) });
		history.set("request_rate\u0000checkout\u0000", { signal: "request_rate", entity: "checkout", dimension: "", points: [...base, ...climb].map(([at]) => ({ at, value: 200 })) });
		const ticks = { spans: [...base, ...climb].map(([at]) => at) };
		const { detections } = judge({ history, ticks, target: LATEST, z: { ...SENSITIVITY_Z.normal, warning: 100, critical: 200 }, horizonMinutes: 60, security: false });
		expect(detections).toEqual([expect.objectContaining({ kind: "prediction", signal: "error_rate", evidence: expect.objectContaining({ threshold: 0.05, etaMinutes: 42 }) })]);
	});

	it("turns span rows into series, with ratios only where there were requests", () => {
		const rows = spanSeries([
			{ bucket: LATEST / 1000, entity: "a", requests: 0, errors: 0, latency_ns: [0, 0], tokens: 10, cost: 0.5, releases: [] },
			{ bucket: LATEST / 1000, entity: "b", requests: 50, errors: 5, latency_ns: [2e6, 9e6], tokens: 0, cost: 0, releases: [""] },
		]);
		expect(rows.filter((r) => r.entity === "a").map((r) => r.signal)).toEqual(["request_rate", "ai_tokens", "ai_spend"]);
		expect(rows.filter((r) => r.entity === "b")).toEqual(
			expect.arrayContaining([expect.objectContaining({ signal: "error_rate", value: 0.1 }), expect.objectContaining({ signal: "latency_p95", value: 9 })])
		);
	});
});
