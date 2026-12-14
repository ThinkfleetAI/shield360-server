/**
 * @jest-environment node
 *
 * SHIELD: feature flags — segments, automatic flips, scheduled rollouts,
 * experiments and per-variant reads. Segments are validated with the engine
 * and under change control, never deletable while a flag names them, and ride
 * in the SDK feed; a flag naming an unknown segment is refused. Automatic
 * changes go through the same change control as their author: applied, held
 * for approval (a pending change and an alert, nothing written), or held by a
 * freeze; a budget automation fires once per period; a schedule's due steps
 * are applied by the job in order and can be cancelled. Per-variant SQL binds
 * every value from the request.
 */

type Row = Record<string, any>;

function matches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "OR") return (v as Row[]).some((w) => matches(row, w));
		if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("notIn" in v) return !(v.notIn as unknown[]).includes(row[k]);
			if ("not" in v) return row[k] !== v.not;
			if ("lte" in v) return row[k] !== null && row[k] !== undefined && row[k] <= v.lte;
			if ("lt" in v) return row[k] !== null && row[k] !== undefined && row[k] < v.lt;
		}
		return row[k] === v || (v === null && row[k] === undefined);
	});
}

const clone = (v: unknown) => JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(x) : x));

function fakeDb() {
	const tables: Record<string, Row[]> = {};
	let n = 0;
	const control = new Map<string, Row>();
	const configs = [
		{ id: "cfg_a", projectId: "proj_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", projectId: "proj_b", project: { organisationId: "org_b" } },
	];
	const withInclude = (row: Row | undefined, args: Row) => {
		if (!row) return row ?? null;
		if (args?.include?.flag) return { ...row, flag: tables.featureFlag?.find((f) => f.id === row.flagId) ?? null };
		return row;
	};
	const table = (name: string) => {
		const rows = (tables[name] = tables[name] || []);
		return {
			findMany: jest.fn(async (args: Row = {}) => rows.filter((r) => matches(r, args.where)).map((r) => withInclude(r, args))),
			findFirst: jest.fn(async (args: Row = {}) => withInclude(rows.find((r) => matches(r, args.where)), args)),
			findUnique: jest.fn(async (args: Row = {}) => withInclude(rows.find((r) => matches(r, args.where)), args)),
			count: jest.fn(async (args: Row = {}) => rows.filter((r) => matches(r, args.where)).length),
			create: jest.fn(async (args: Row) => {
				const row = { id: `${name}${++n}`, createdAt: new Date(), updatedAt: new Date(), ...clone(args.data) };
				rows.push(row);
				return withInclude(row, args);
			}),
			updateMany: jest.fn(async ({ where, data }: Row) => {
				const hit = rows.filter((r) => matches(r, where));
				for (const r of hit) Object.assign(r, clone(data), { updatedAt: new Date() });
				return { count: hit.length };
			}),
			update: jest.fn(async ({ where, data }: Row) => Object.assign(rows.find((r) => r.id === where.id)!, clone(data))),
			deleteMany: jest.fn(async ({ where }: Row) => {
				const keep = rows.filter((r) => !matches(r, where));
				const count = rows.length - keep.length;
				rows.splice(0, rows.length, ...keep);
				return { count };
			}),
		};
	};
	const db: Row = {
		tables,
		control,
		databaseConfig: { findUnique: jest.fn(async ({ where }: Row) => configs.find((c) => c.id === where.id) || null) },
		user: { findMany: jest.fn(async () => [{ id: "author", email: "author@example.com" }, { id: "approver", email: "approver@example.com" }]) },
		policyChangeControl: { findUnique: jest.fn(async ({ where }: Row) => control.get(where.organisationId) || null) },
	};
	for (const name of ["featureFlag", "featureFlagVersion", "featureFlagSegment", "featureFlagSchedule", "featureFlagAutomation", "featureFlagExperiment", "pendingPolicyChange", "budget", "detectionRule"]) {
		db[name] = table(name);
	}
	db.$transaction = jest.fn(async (work: (tx: Row) => Promise<unknown>) => work(db));
	return db;
}

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "author", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Flags from "@/app/api/flags/route";
import * as Segments from "@/app/api/flags/segments/route";
import * as Segment from "@/app/api/flags/segments/[id]/route";
import * as Schedules from "@/app/api/flags/schedules/route";
import * as CancelSchedule from "@/app/api/flags/schedules/[id]/cancel/route";
import * as Automations from "@/app/api/flags/automations/route";
import * as Experiments from "@/app/api/flags/experiments/route";
import * as Rules from "@/app/api/flags/rules/route";
import * as Cron from "@/app/api/flags/cron/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { evaluate } from "@/lib/platform/flags/engine";
import { onBudgetMeasured, onDetectionFired } from "@/lib/platform/flags/automations";
import { runDueSchedules } from "@/lib/platform/flags/schedules";
import { applyAction, parseFlagAction } from "@/lib/platform/flags/automatic";
import { experimentAggregates, metricSql, variantMetrics } from "@/lib/platform/flags/variants";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const READER = ["flags.read", "observability.read"];
const MANAGER = [...READER, "flags.manage"];
const APPROVER = [...MANAGER, "policies.approve"];

function as(userId: string, permissions: string[], organisationId = "org_a") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) });
}

function req(method: string, path: string, body?: unknown, raw?: string) {
	return new Request(`https://app.shield360.ai${path}`, {
		method,
		headers: body === undefined && raw === undefined ? {} : { "content-type": "application/json" },
		body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
	});
}

async function call(handler: any, request: Request, params?: Record<string, string>) {
	const response = await handler(request, { params: params || {} });
	const text = await response.text();
	return { status: response.status as number, body: (text ? JSON.parse(text) : null) as any };
}

const MODEL_FLAG = {
	key: "support-model",
	name: "Support model",
	type: "string",
	variations: [
		{ key: "premium", value: "openai/gpt-4o" },
		{ key: "cheap", value: "openai/gpt-4o-mini" },
	],
	offVariation: "cheap",
	on: true,
	rules: [],
	fallthrough: { variation: "premium" },
};
const BETA = { key: "beta-users", name: "Beta users", conditions: [{ attribute: "groups", operator: "in", values: ["beta"] }] };

let db: any;
const requireApproval = () => db.control.set("org_a", { requireApproval: true, commentMode: "off", freezeEnabled: false, freezeExceptionUserIds: [], freezeReason: "", updatedAt: new Date() });
const freeze = () => db.control.set("org_a", { requireApproval: false, commentMode: "off", freezeEnabled: true, freezeStartsAt: null, freezeEndsAt: null, freezeExceptionUserIds: [], freezeReason: "Release week", updatedAt: new Date() });
const actions = () => mocked(writeAuditEvent).mock.calls.map(([r]) => r.action);
const flags = () => db.tables.featureFlag as Row[];

beforeEach(() => {
	jest.clearAllMocks();
	db = mockHolder.db = fakeDb();
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as("author", MANAGER);
});

const createFlag = async (body: Row = MODEL_FLAG) => {
	const res = await call(Flags.POST, req("POST", "/api/flags", body));
	expect(res.status).toBe(201);
	return res.body.data.id as string;
};

describe("segments", () => {
	it("are validated with the engine and refused to a reader", async () => {
		expect((await call(Segments.POST, req("POST", "/api/flags/segments", { ...BETA, conditions: [] }))).body.detail).toMatchObject({ code: "conditions_count" });
		expect((await call(Segments.POST, req("POST", "/api/flags/segments", { ...BETA, conditions: [{ attribute: "segment", operator: "in_segment", values: ["x"] }] }))).body.detail).toMatchObject({ code: "segment_nested" });
		expect((await call(Segments.POST, req("POST", "/api/flags/segments", undefined, "{nope"))).status).toBe(400);
		as("viewer", READER);
		expect((await call(Segments.POST, req("POST", "/api/flags/segments", BETA))).status).toBe(403);
		expect((await call(Segments.GET, req("GET", "/api/flags/segments"))).status).toBe(200);
	});

	it("must exist before a flag names them, ride in the feed, and cannot be deleted while named", async () => {
		const flag = { ...MODEL_FLAG, rules: [{ id: "r1", conditions: [{ attribute: "segment", operator: "in_segment", values: ["beta-users"] }], serve: { variation: "cheap" } }] };
		const refused = await call(Flags.POST, req("POST", "/api/flags", flag));
		expect(refused.status).toBe(400);
		expect(refused.body.detail).toMatchObject({ code: "segment_unknown" });

		const seg = await call(Segments.POST, req("POST", "/api/flags/segments", BETA));
		expect(seg.status).toBe(201);
		await createFlag(flag);
		expect(actions()).toEqual(expect.arrayContaining(["feature-flag-segment.create", "feature-flag.create"]));

		mocked(resolveRequestAuth).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg_a" }]);
		const feed = await call(Rules.GET, req("GET", "/api/flags/rules"));
		expect(feed.status).toBe(200);
		expect(feed.body.segments).toEqual([{ key: "beta-users", conditions: BETA.conditions, version: 1 }]);
		expect(evaluate(feed.body.flags[0], { key: "u1", groups: ["beta"] }, feed.body.segments)).toMatchObject({ variation: "cheap", reason: { kind: "RULE_MATCH" } });

		const list = await call(Segments.GET, req("GET", "/api/flags/segments"));
		expect(list.body.data.segments[0].usedBy).toEqual(["support-model"]);
		const del = await call(Segment.DELETE, req("DELETE", `/api/flags/segments/${seg.body.data.id}`), { id: seg.body.data.id });
		expect(del.status).toBe(409);
		expect(db.tables.featureFlagSegment).toHaveLength(1);
	});

	it("never reach another environment's segment", async () => {
		const seg = await call(Segments.POST, req("POST", "/api/flags/segments", BETA));
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		as("other", MANAGER, "org_b");
		const res = await call(Segment.PATCH, req("PATCH", `/api/flags/segments/${seg.body.data.id}`, { name: "Mine" }), { id: seg.body.data.id });
		expect(res.status).toBe(404);
	});

	it("wait for a second person when approval is required", async () => {
		requireApproval();
		const res = await call(Segments.POST, req("POST", "/api/flags/segments", BETA));
		expect(res.status).toBe(202);
		expect(res.body.pendingChange).toMatchObject({ targetType: "feature_flag_segment", status: "pending" });
		expect(db.tables.featureFlagSegment ?? []).toHaveLength(0);
		as("approver", APPROVER);
		const approved = await call(APPROVE, req("POST", `/api/compliance/change-control/changes/${res.body.pendingChange.id}/approve`, {}), { id: res.body.pendingChange.id });
		expect(approved.status).toBe(200);
		expect(db.tables.featureFlagSegment[0]).toMatchObject({ key: "beta-users", version: 1 });
		expect(db.tables.pendingPolicyChange[0].targetId).toBe(db.tables.featureFlagSegment[0].id);
	});
});

describe("automatic flips", () => {
	const budget = (over: Row = {}) => {
		const row = { id: "bud1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Support", scopeType: "project", ...over };
		db.tables.budget.push(row);
		return row;
	};
	const automation = async (flagId: string, over: Row = {}) =>
		call(Automations.POST, req("POST", "/api/flags/automations", { flagId, name: "Cheaper at 90%", triggerType: "budget", budgetId: "bud1", threshold: 90, action: { kind: "serve", variation: "cheap", everyone: true }, ...over }));

	it("validate the action against the flag and the budget against the environment", async () => {
		const flagId = await createFlag();
		budget({ id: "bud_other", databaseConfigId: "cfg_b", projectId: "proj_b", organisationId: "org_b" });
		expect((await automation(flagId, { budgetId: "bud_other" })).body.detail).toMatchObject({ path: "budgetId" });
		budget();
		expect((await automation(flagId, { action: { kind: "serve", variation: "nope" } })).body.detail).toMatchObject({ path: "action" });
		expect((await automation(flagId, { threshold: 0 })).body.detail).toMatchObject({ path: "threshold" });
		expect((await automation(flagId)).status).toBe(201);
	});

	it("fire once per budget period, as their author, with a version and an alert", async () => {
		const flagId = await createFlag();
		const b = budget();
		await automation(flagId);
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 80, amount: 100 });
		expect(flags()[0].version).toBe(1);
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 95, amount: 100 });
		expect(flags()[0]).toMatchObject({ version: 2, fallthrough: { variation: "cheap" }, rules: [], updatedByUserId: "author" });
		expect(db.tables.featureFlagVersion.at(-1).comment).toContain("Support reached 90%");
		expect(actions()).toContain("feature-flag.update");
		expect(mocked(emitAlertEvent)).toHaveBeenCalledWith(expect.objectContaining({ kind: "feature_flag.changed_automatically", severity: "info" }));
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 99, amount: 100 });
		expect(flags()[0].version).toBe(2);
		expect(db.tables.featureFlagAutomation[0].lastOutcome).toBe("applied");
	});

	it("become a pending change, not a write, when approval is required", async () => {
		const flagId = await createFlag();
		const b = budget();
		await automation(flagId);
		requireApproval();
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 95, amount: 100 });
		expect(flags()[0].version).toBe(1);
		expect(db.tables.pendingPolicyChange[0]).toMatchObject({ targetType: "feature_flag", targetId: flagId, authorUserId: "author", status: "pending" });
		expect(mocked(emitAlertEvent)).toHaveBeenCalledWith(expect.objectContaining({ kind: "feature_flag.automatic_change_held", severity: "warning" }));
		expect(db.tables.featureFlagAutomation[0].lastOutcome).toBe("pending");
	});

	it("are held by a freeze and fire again once it lifts", async () => {
		const flagId = await createFlag();
		const b = budget();
		await automation(flagId);
		freeze();
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 95, amount: 100 });
		expect(flags()[0].version).toBe(1);
		expect(db.tables.featureFlagAutomation[0]).toMatchObject({ lastOutcome: "frozen", lastFiredKey: null });
		db.control.clear();
		await onBudgetMeasured(b, { periodKey: "2026-10", spent: 95, amount: 100 });
		expect(flags()[0].version).toBe(2);
	});

	it("from a detection rule respect the cooldown", async () => {
		const flagId = await createFlag();
		db.tables.detectionRule.push({ id: "rule1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Jailbreak" });
		const res = await call(Automations.POST, req("POST", "/api/flags/automations", { flagId, name: "Kill", triggerType: "detection", detectionRuleId: "rule1", action: { kind: "off" }, cooldownMinutes: 60 }));
		expect(res.status).toBe(201);
		const rule = { id: "rule1", organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", name: "Jailbreak" };
		const t0 = new Date("2026-10-29T10:00:00Z");
		await onDetectionFired(rule, t0);
		expect(flags()[0]).toMatchObject({ on: false, version: 2 });
		await call(Flags.GET, req("GET", "/api/flags"));
		flags()[0].on = true;
		await onDetectionFired(rule, new Date(t0.getTime() + 10 * 60_000));
		expect(flags()[0].on).toBe(true);
	});
});

describe("actions", () => {
	it("parse only what fits the flag", () => {
		expect(parseFlagAction({ kind: "rollout", weights: [{ variation: "a", weight: 10000 }, { variation: "b", weight: 90000 }] }, ["a", "b"])).toEqual({ kind: "rollout", weights: [{ variation: "a", weight: 10000 }, { variation: "b", weight: 90000 }] });
		expect(parseFlagAction({ kind: "rollout", weights: [{ variation: "a", weight: 10000 }] }, ["a", "b"])).toBeNull();
		expect(parseFlagAction({ kind: "serve", variation: "c" }, ["a", "b"])).toBeNull();
		expect(parseFlagAction({ kind: "drop" })).toBeNull();
	});

	it("keep the rollout's bucketing attribute", () => {
		const fields = { ...MODEL_FLAG, description: "", archived: false, appName: null, fallthrough: { rollout: { bucketBy: "tenant", weights: [{ variation: "premium", weight: 100000 }] } } } as any;
		expect(applyAction(fields, { kind: "rollout", weights: [{ variation: "premium", weight: 50000 }, { variation: "cheap", weight: 50000 }] }).fallthrough).toEqual({
			rollout: { bucketBy: "tenant", weights: [{ variation: "premium", weight: 50000 }, { variation: "cheap", weight: 50000 }] },
		});
	});
});

describe("scheduled rollouts", () => {
	const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
	const rollout = (pct: number) => ({ kind: "rollout", weights: [{ variation: "cheap", weight: pct * 1000 }, { variation: "premium", weight: (100 - pct) * 1000 }] });

	it("refuse steps out of order or in the past", async () => {
		const flagId = await createFlag();
		const past = await call(Schedules.POST, req("POST", "/api/flags/schedules", { flagId, steps: [{ at: "2020-01-01T00:00:00Z", action: rollout(10) }] }));
		expect(past.status).toBe(400);
		const order = await call(Schedules.POST, req("POST", "/api/flags/schedules", { flagId, steps: [{ at: at(20), action: rollout(10) }, { at: at(10), action: rollout(50) }] }));
		expect(order.body.detail).toMatchObject({ path: "steps.1.at" });
	});

	it("apply due steps in order through the job, and stop when cancelled", async () => {
		const flagId = await createFlag();
		const res = await call(Schedules.POST, req("POST", "/api/flags/schedules", { flagId, name: "Ramp", steps: [{ at: at(1), action: rollout(10) }, { at: at(60), action: rollout(50) }, { at: at(120), action: rollout(100) }] }));
		expect(res.status).toBe(201);
		const first = await runDueSchedules(new Date(Date.now() + 2 * 60_000));
		expect(first).toMatchObject({ considered: 1, applied: 1 });
		expect(flags()[0].fallthrough.rollout.weights[0]).toEqual({ variation: "cheap", weight: 10000 });
		const row = db.tables.featureFlagSchedule[0];
		expect(row.steps.map((s: Row) => s.status)).toEqual(["applied", "scheduled", "scheduled"]);
		expect(new Date(row.nextRunAt).getTime()).toBe(new Date(row.steps[1].at).getTime());

		const cancelled = await call(CancelSchedule.POST, req("POST", `/api/flags/schedules/${row.id}/cancel`), { id: row.id });
		expect(cancelled.body.data).toMatchObject({ status: "cancelled" });
		expect(await runDueSchedules(new Date(Date.now() + 200 * 60_000))).toMatchObject({ considered: 0 });
		expect(flags()[0].version).toBe(2);
	});

	it("hold a step during a freeze", async () => {
		const flagId = await createFlag();
		await call(Schedules.POST, req("POST", "/api/flags/schedules", { flagId, steps: [{ at: at(1), action: rollout(10) }] }));
		freeze();
		expect(await runDueSchedules(new Date(Date.now() + 2 * 60_000))).toMatchObject({ held: 1 });
		expect(db.tables.featureFlagSchedule[0]).toMatchObject({ status: "active" });
		db.control.clear();
		expect(await runDueSchedules(new Date(Date.now() + 3 * 60_000))).toMatchObject({ applied: 1 });
		expect(db.tables.featureFlagSchedule[0]).toMatchObject({ status: "completed" });
	});

	it("run only for the cron", async () => {
		expect((await call(Cron.POST, req("POST", "/api/flags/cron"))).status).toBe(401);
	});
});

describe("experiments and per-variant reads", () => {
	it("validate the metric and control", async () => {
		const flagId = await createFlag();
		expect((await call(Experiments.POST, req("POST", "/api/flags/experiments", { flagId, name: "x", metric: { kind: "attribute", attribute: "bad name" }, controlVariation: "premium" }))).body.detail).toMatchObject({ path: "metric.attribute" });
		expect((await call(Experiments.POST, req("POST", "/api/flags/experiments", { flagId, name: "x", metric: { kind: "cost" }, controlVariation: "nope" }))).body.detail).toMatchObject({ path: "controlVariation" });
		const ok = await call(Experiments.POST, req("POST", "/api/flags/experiments", { flagId, name: "Cheaper model", metric: { kind: "cost" }, controlVariation: "premium" }));
		expect(ok.status).toBe(201);
		expect(ok.body.data).toMatchObject({ metric: { kind: "cost", direction: "decrease" }, minSample: 100, status: "running" });
	});

	it("bind every value from the request", async () => {
		const seen: { sql: string; params: Record<string, unknown> }[] = [];
		const read = async (sql: string, params: Record<string, unknown>) => {
			seen.push({ sql, params });
			return [{ variation: "cheap", traces: 3, calls: 4, cost_per_call: 0.01, p50_ms: 100, p95_ms: 300, error_rate: 0.25, evaluations: 2, passed: 1, mean_score: 0.4 }];
		};
		const window = { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-08T00:00:00Z") };
		const report = await variantMetrics("cfg_a", "support-model", window, { read, table: "`db`.`otel_traces`" });
		expect(report.variants[0]).toMatchObject({ variation: "cheap", calls: 4, costPerCall: 0.01, errorRate: 0.25, evaluations: 2, evalPassRate: 0.5 });
		for (const { sql, params } of seen) {
			expect(sql).not.toContain("support-model");
			expect(sql).not.toContain("2026-10");
			expect(params).toMatchObject({ attr: "shield360.flag.support-model", from: window.from.toISOString(), to: window.to.toISOString() });
		}
		expect(seen[1].sql).toContain("`db`.shield360_evaluation");

		const { sql, params } = metricSql("t", { kind: "conversion_attribute", attribute: "app.converted", value: "yes'; DROP", direction: "increase" });
		expect(sql).not.toContain("DROP");
		expect(params).toEqual({ mattr: "app.converted", mvalue: "yes'; DROP" });
		expect(await experimentAggregates("cfg_a", "Not A Key", { kind: "cost", direction: "decrease" }, window, { read, table: "t" })).toEqual([]);
	});
});
