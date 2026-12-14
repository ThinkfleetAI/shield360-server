/**
 * @jest-environment node
 */
// SHIELD: behavior learning — the security boundaries: read bounds of every
// ClickHouse read, the rules engine's anomaly condition, the protect hook's
// guardrails (monitor by default, confidence threshold, org opt-in, allow
// lists, private and console addresses, cooldown), and the routes (scope,
// malformed input, cross-environment ids).

const mockTriage = jest.fn();
const mockLabel = jest.fn();
const mockBlock = jest.fn();
const mockResponseCaller = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_: string, h: unknown) => h }));
jest.mock("@/lib/rbac/current", () => ({ withCurrentOrganisationPermission: (_: string, h: unknown) => h }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/behavior/scope", () => {
	class BehaviorError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return {
		BEHAVIOR_HEADERS: {},
		BehaviorError,
		withBehaviorScope: async (_: Request, work: (s: unknown) => Promise<unknown>) => {
			try {
				return Response.json({ data: await work({ databaseConfigId: "cfg-A", organisationId: "org-A", userId: "u1", canManage: true }) });
			} catch (err) {
				return Response.json({ err: (err as Error).message }, { status: (err as { status?: number }).status ?? 500 });
			}
		},
	};
});
jest.mock("@/lib/behavior/traffic/store", () => ({
	triageAnomaly: (...a: unknown[]) => mockTriage(...a),
	labelPattern: (...a: unknown[]) => mockLabel(...a),
	getAutoAct: jest.fn(async () => false),
	setAutoAct: jest.fn(async (_: string, v: boolean) => v),
}));
jest.mock("@/lib/behavior/traffic/block", () => {
	const actual = jest.requireActual("@/lib/behavior/traffic/block");
	return { ...actual, blockAnomalyTarget: (...a: unknown[]) => mockBlock(...a) };
});
jest.mock("@/lib/platform/response-rules/http", () => ({
	NO_STORE: {},
	responseCaller: (...a: unknown[]) => mockResponseCaller(...a),
	malformed: () => Response.json({ err: "malformed" }, { status: 400 }),
	readJson: async (r: Request) => {
		try {
			return { ok: true, body: await r.json() };
		} catch {
			return { ok: false };
		}
	},
	paramOf: async (c: { params?: Promise<Record<string, string>> }, n: string) => (await c?.params)?.[n] ?? null,
}));
jest.mock("@/lib/security/rules/http", () => ({ rulesCaller: (...a: unknown[]) => mockResponseCaller(...a), commitRuleSet: jest.fn() }));
jest.mock("@/lib/security/rules/store", () => ({ getRuleSet: jest.fn() }));

import { agentQuery, edgeQuery, rawWindow, READ_LIMITS, READ_SETTINGS, ReadBoundError, rollupQuery, sequenceQuery } from "@/lib/behavior/traffic/sql";
import { parseRule, type SecurityRule } from "@/lib/security/rules/model";
import { compileEdge } from "@/lib/security/rules/compile";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { planProtect, protectAnomalies, type ProtectDeps } from "@/lib/behavior/traffic/protect";
import { parseProtectBody, withProtectRule } from "@/lib/behavior/traffic/block";
import type { RecordedAnomaly } from "@/lib/behavior/traffic/learn";
import { PATCH as patchAnomaly } from "@/app/api/telemetry/behavior/learned/anomalies/[id]/route";
import { PATCH as patchPattern } from "@/app/api/telemetry/behavior/learned/patterns/[id]/route";
import { POST as postBlock } from "@/app/api/telemetry/behavior/learned/anomalies/[id]/block/route";
import { PUT as putProtect } from "@/app/api/telemetry/behavior/learned/protect/route";

const HOUR = 3_600_000;
const T = Date.UTC(2026, 10, 2, 3);

describe("read bounds", () => {
	it("never reads raw spans over more than an hour", () => {
		for (const q of [edgeQuery, sequenceQuery, agentQuery]) {
			expect(q({ from: T - HOUR, to: T }).windowMs).toBe(HOUR);
			expect(() => q({ from: T - HOUR - 1, to: T })).toThrow(ReadBoundError);
			expect(() => q({ from: T, to: T })).toThrow(ReadBoundError);
		}
		expect(() => rawWindow({ from: T - 2 * HOUR, to: T })).toThrow(ReadBoundError);
	});

	it("reads at most four weeks, and only of the hourly rollups", () => {
		const q = rollupQuery({ from: T - 28 * 24 * HOUR, to: T });
		expect(q.kind).toBe("rollup");
		expect(q.sql).toContain("FROM shield360_trace_rollup_1h");
		expect(q.sql).not.toContain("otel_traces");
		expect(() => rollupQuery({ from: T - 29 * 24 * HOUR, to: T })).toThrow(ReadBoundError);
	});

	it("limits rows, binds every value and stops on the server after 10 seconds", () => {
		for (const q of [edgeQuery({ from: T - HOUR, to: T }), sequenceQuery({ from: T - HOUR, to: T }), agentQuery({ from: T - HOUR, to: T }), rollupQuery({ from: T - HOUR, to: T })]) {
			expect(q.sql).toMatch(/LIMIT \{limit:UInt32\}/);
			expect(q.sql).toMatch(/\{from:(Int64|UInt32)\}/);
			expect(q.sql).not.toMatch(/\d{12,}/);
		}
		expect(READ_SETTINGS).toMatchObject({ readonly: "1", max_execution_time: 10, read_overflow_mode: "throw" });
		expect(READ_LIMITS.queriesPerRun).toBeLessThanOrEqual(6);
	});

	it("keeps networks, never full addresses", () => {
		expect(edgeQuery({ from: T - HOUR, to: T }).sql).toContain("4294967040");
	});
});

const rule = (over: Record<string, unknown> = {}) => parseRule({ id: "behavior-protect-client", name: "Abnormal", threat: { kind: "abnormal_behavior", subject: "client", minConfidence: 0.9 }, action: { type: "block" }, ...over });

describe("the rules engine's anomaly condition", () => {
	it("parses, with bounded confidence, the actions it can take, and no pinned layer", () => {
		expect(rule().ok).toBe(true);
		expect(rule({ threat: { kind: "abnormal_behavior", subject: "client", minConfidence: 0.5 } })).toMatchObject({ ok: false, problem: "behavior" });
		expect(rule({ threat: { kind: "abnormal_behavior", subject: "person", minConfidence: 0.9 } })).toMatchObject({ ok: false, problem: "behavior" });
		expect(rule({ action: { type: "allow" } })).toMatchObject({ ok: false, problem: "action_threat" });
		expect(rule({ enforcedAt: "edge" })).toMatchObject({ ok: false, problem: "enforced_at" });
	});

	it("compiles to no layer and says who decides it", () => {
		const r = rule();
		if (!r.ok) throw new Error("rule");
		const { edge, results } = compileEdge({ rules: [r.rule], groups: { packs: {}, crawlerVerify: null } }, { settings: emptyEdgeWaf(), appRoutes: {}, ourPeople: [] });
		expect(results[r.rule.id]).toMatchObject({ status: "not_applicable", notes: [{ code: "behavior_engine" }] });
		expect(edge.deny).toEqual([]);
	});

	it("the protect control writes one rule, and removes it for off", () => {
		const set = { rules: [] as SecurityRule[], groups: { packs: {}, crawlerVerify: null } };
		const added = withProtectRule(set, { mode: "monitor", minConfidence: 0.9 }, "n", "note")!;
		expect(added.rules).toHaveLength(1);
		expect(parseRule(added.rules[0]).ok).toBe(true);
		expect(withProtectRule(added, { mode: "monitor", minConfidence: 0.9 }, "n", "note")).toBeNull();
		expect(withProtectRule(added, { mode: "off", minConfidence: 0.9 }, "n", "note")!.rules).toHaveLength(0);
		expect(parseProtectBody({ mode: "block", minConfidence: 0.7 })).toBeNull();
		expect(parseProtectBody({ mode: "block", minConfidence: 0.95, autoAct: "yes" })).toBeNull();
		expect(parseProtectBody({ mode: "challenge" })).toEqual({ mode: "challenge", minConfidence: 0.9 });
	});
});

const anomaly = (over: Partial<RecordedAnomaly> = {}): RecordedAnomaly => ({
	id: "an1",
	created: true,
	subjectKind: "client",
	subjectKey: "203.0.113.0/24",
	app: "payments-api",
	source: "edge",
	windowStart: T,
	windowEnd: T + 600_000,
	score: 0.99,
	confidence: 0.95,
	severity: "critical",
	factors: [{ kind: "volume_spike", weight: 0.99, ratio: 40 }],
	provenance: { profileId: "p", windowsLearned: 1000, daysLearned: 7, baseline: "seasonal", windowStart: T, windowEnd: T + 600_000, source: "edge", confirmed: 0, dismissed: 0 },
	observation: { start: T, minutes: 10, count: 4000, facets: { route: { "payments-api /export": 4000 } } },
	blockTarget: "203.0.113.0/24",
	...over,
});

describe("protect", () => {
	const rules = () => {
		const r = rule();
		if (!r.ok) throw new Error("rule");
		return [r.rule];
	};

	it("does nothing without a rule, and skips below the rule's confidence or without a target", () => {
		expect(planProtect([], anomaly(), true)).toEqual({ kind: "none" });
		expect(planProtect(rules(), anomaly({ confidence: 0.85 }), true)).toMatchObject({ kind: "skip", record: { reason: "below_confidence" } });
		expect(planProtect(rules(), anomaly({ blockTarget: null }), true)).toMatchObject({ kind: "skip", record: { reason: "no_target" } });
		expect(planProtect(rules(), anomaly({ subjectKind: "agent" }), true)).toEqual({ kind: "none" });
	});

	it("only records until the organization opts in", () => {
		expect(planProtect(rules(), anomaly(), false)).toMatchObject({ kind: "decide", rule: { mode: "monitor", action: "block" } });
		expect(planProtect(rules(), anomaly(), true)).toMatchObject({ kind: "decide", rule: { mode: "enforce", blockTtlMinutes: 60 } });
	});

	const deps = (over: Partial<ProtectDeps> = {}) => {
		const acts: { outcome: string; reason: string | null; target: string }[] = [];
		const d: ProtectDeps = {
			rules: async () => rules(),
			autoAct: async () => true,
			guard: async () => ({ allow: [], protectedAddresses: new Set<string>() }),
			lastActionAt: async () => null,
			act: async (_env, _rule, target, _obs, outcome, _action, reason) => {
				acts.push({ outcome, reason, target });
				return "ra1";
			},
			record: async () => undefined,
			...over,
		};
		return { d, acts };
	};
	const env = { databaseConfigId: "cfg-A", projectId: "p", organisationId: "o" };

	it("blocks through the shared path when opted in, confident and unguarded", async () => {
		const { d, acts } = deps();
		await protectAnomalies(env, [anomaly()], d, new Date(T));
		expect(acts).toEqual([{ outcome: "blocked", reason: null, target: "203.0.113.0/24" }]);
	});

	it("records 'monitored' without the opt-in", async () => {
		const { d, acts } = deps({ autoAct: async () => false });
		await protectAnomalies(env, [anomaly()], d, new Date(T));
		expect(acts[0].outcome).toBe("monitored");
	});

	it("never acts on allow-listed, private or console addresses, nor inside the cooldown", async () => {
		let r = deps({ guard: async () => ({ allow: ["203.0.113.0/24"], protectedAddresses: new Set<string>() }) });
		await protectAnomalies(env, [anomaly()], r.d, new Date(T));
		expect(r.acts[0]).toMatchObject({ outcome: "skipped", reason: "allow_listed" });
		r = deps();
		await protectAnomalies(env, [anomaly({ blockTarget: "10.2.0.0/24", subjectKey: "10.2.0.0/24" })], r.d, new Date(T));
		expect(r.acts[0]).toMatchObject({ outcome: "alerted", reason: "private" });
		r = deps({ guard: async () => ({ allow: [], protectedAddresses: new Set(["203.0.113.7"]) }) });
		await protectAnomalies(env, [anomaly()], r.d, new Date(T));
		expect(r.acts[0]).toMatchObject({ outcome: "alerted", reason: "console_address" });
		r = deps({ lastActionAt: async () => new Date(T - 60_000) });
		await protectAnomalies(env, [anomaly()], r.d, new Date(T));
		expect(r.acts).toHaveLength(0);
	});
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (body: string) => new Request("http://x/api", { method: "PATCH", body, headers: { "Content-Type": "application/json" } });

describe("routes", () => {
	beforeEach(() => {
		mockTriage.mockReset();
		mockLabel.mockReset();
		mockBlock.mockReset();
		mockResponseCaller.mockReset();
	});

	it("refuses malformed JSON, bad ids and bad statuses", async () => {
		expect((await patchAnomaly(json("{"), ctx("a1"))).status).toBe(400);
		expect((await patchAnomaly(json('{"status":"blocked"}'), ctx("a1"))).status).toBe(400);
		expect((await patchAnomaly(json('{"status":"expected"}'), ctx("../x"))).status).toBe(400);
		expect((await patchPattern(json('{"label":"bogus"}'), ctx("p1"))).status).toBe(400);
		expect(mockTriage).not.toHaveBeenCalled();
	});

	it("acts only inside the caller's environment: another environment's id is not found", async () => {
		mockTriage.mockResolvedValue(null);
		const res = await patchAnomaly(json('{"status":"expected"}'), ctx("other-env-id"));
		expect(res.status).toBe(404);
		expect(mockTriage).toHaveBeenCalledWith("cfg-A", "other-env-id", "expected", "u1");
		mockLabel.mockResolvedValue(null);
		expect((await patchPattern(json('{"label":"expected"}'), ctx("p1"))).status).toBe(404);
		expect(mockLabel.mock.calls[0][0]).toBe("cfg-A");
	});

	it("block: the caller's environment, its refusals, and nothing without a session", async () => {
		mockResponseCaller.mockResolvedValue([Response.json({ err: "no" }, { status: 403 }), null]);
		expect((await postBlock(new Request("http://x", { method: "POST" }), ctx("a1"))).status).toBe(403);
		expect(mockBlock).not.toHaveBeenCalled();
		mockResponseCaller.mockResolvedValue([null, { env: { databaseConfigId: "cfg-A", projectId: "p", organisationId: "o" }, userId: "u1", organisationId: "o", callerAddress: "198.51.100.9" }]);
		mockBlock.mockResolvedValue({ ok: false, reason: "not_found" });
		expect((await postBlock(new Request("http://x", { method: "POST" }), ctx("a1"))).status).toBe(404);
		expect(mockBlock).toHaveBeenCalledWith({ databaseConfigId: "cfg-A", projectId: "p", organisationId: "o" }, "a1", "u1", "198.51.100.9");
		mockBlock.mockResolvedValue({ ok: false, reason: "private" });
		expect((await postBlock(new Request("http://x", { method: "POST" }), ctx("a1"))).status).toBe(400);
	});

	it("protect: malformed and out-of-range input are refused before anything is read", async () => {
		expect((await putProtect(new Request("http://x", { method: "PUT", body: "{" }))).status).toBe(400);
		expect((await putProtect(new Request("http://x", { method: "PUT", body: JSON.stringify({ mode: "block", minConfidence: 0.2 }) }))).status).toBe(400);
		expect(mockResponseCaller).not.toHaveBeenCalled();
	});
});
