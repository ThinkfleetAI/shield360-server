/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — the API. Reading needs provenance.read and
 * exporting provenance.export, for a session or a project API key; the tenant
 * is the key's own database config (or the session's current one), never one
 * a query names; every query carries that tenant's predicate; malformed ids
 * are refused before anything is read; and the export is CSV or JSON with the
 * cost per outcome.
 */
// SHIELD: activity provenance integrity — the export reads the chain's head, checkpoints and keys.
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		provenanceChainHead: { findUnique: jest.fn(async () => null) },
		provenanceCheckpoint: { findMany: jest.fn(async () => []), findFirst: jest.fn(async () => null) },
		attestationKey: { findUnique: jest.fn(async () => null) },
		retiredAttestationKey: { findMany: jest.fn(async () => []) },
		provenanceTombstone: { findMany: jest.fn(async () => []) },
		auditEvent: { findMany: jest.fn(async () => []) },
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn(async () => [null, { createdByUserId: "user_key_owner", databaseConfigId: "cfg_b" }]) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "api_key", actorId: "key_1", organisationId: "org_b" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/provenance/route";
import * as RecordRoute from "@/app/api/provenance/record/route";
import * as SessionRoute from "@/app/api/provenance/session/route";
import * as Export from "@/app/api/provenance/export/route";
import * as Cost from "@/app/api/provenance/cost/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { writeAuditEvent } from "@/lib/audit/record";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN } from "@/constants/route";
import { MIDDLEWARE_DATABASE_CONFIG_HEADER } from "@/constants/shield360-context";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
	async text() {
		return typeof this.body === "string" ? this.body : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const asKey = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_key_owner", organisationId: "org_b", permissions: new Set(permissions) });

const keyed = (path: string, boundTo = "cfg_b") =>
	new Request(`http://localhost${path}`, { method: "GET", headers: { Authorization: "Bearer s360_test_key", [MIDDLEWARE_DATABASE_CONFIG_HEADER]: boundTo } });

const ROW = {
	record_id: "0123456789abcdef0123456789abcdef",
	seq: "1",
	occurred_at: "2026-09-20 10:00:00.000",
	ended_at: "2026-09-20 10:00:01.000",
	duration_ms: 1000,
	source: "coding_agent",
	agent: "claude-code",
	action_type: "cloud_cli",
	action_tool: "Bash",
	action_text: "aws s3 ls --token [password:fp_01234567]",
	action_retained: 1,
	target_host: "",
	target_resource: "s3://acme",
	target_cloud_provider: "aws",
	privilege_level: "admin",
	privilege_reasons: ["iam_change"],
	result: "success",
	exit_code: null,
	policy_decision: "none",
	delegation: '[{"type":"human","id":"ana"},{"type":"agent","id":"claude-code"}]',
	initiating_human: "ana",
	acting_principal: "claude-code",
	session_id: "sess-1",
	cost_usd: 0.5,
	tool_cost_usd: 0,
	record_hash: "f".repeat(64),
};

let queries: string[] = [];
beforeEach(() => {
	jest.clearAllMocks();
	queries = [];
	asKey(["provenance.read", "provenance.export"]);
	mocked(intelligenceDataCollector).mockImplementation(async ({ query }: { query: string }) => {
		queries.push(query);
		if (query.includes("countIf(") && query.includes("AS agents")) return { data: [{ actions: 1, succeeded: 1, agents: 1, people: 1, agent_options: ["claude-code"] }] };
		if (query.includes("GROUP BY sid")) return { data: [{ sid: "sess-1", cost: 2, tool_cost: 0, actions: 4, ok: 3, bad: 1, outcome: "merged", prs: 1 }] };
		return { data: [ROW] };
	});
});

it("lets an API key reach every provenance route through the middleware", () => {
	for (const path of ["/api/provenance", "/api/provenance/record", "/api/provenance/session", "/api/provenance/cost", "/api/provenance/export"]) {
		expect(ALLOWED_SHIELD360_ROUTES_WITH_TOKEN).toContain(path);
	}
});

it("lists the key's own environment, whatever the query names, with every query scoped to it", async () => {
	const response = await List.GET(keyed("/api/provenance?summary=1&databaseConfigId=cfg_a&tenantId=cfg_a&agent=claude-code"));
	expect(response.status).toBe(200);
	const body = await response.json();
	expect(body.data.rows[0]).toMatchObject({ recordId: ROW.record_id, actionText: ROW.action_text, privilegeReasons: ["iam_change"], delegation: [{ type: "human", id: "ana" }, { type: "agent", id: "claude-code" }] });
	expect(body.data.summary.actions).toBe(1);
	expect(queries.length).toBeGreaterThan(0);
	for (const q of queries) {
		expect(q).toContain(tenantPredicate("cfg_b"));
		expect(q).not.toContain("cfg_a");
	}
	expect(mocked(intelligenceDataCollector).mock.calls.every(([, , tenant]) => tenant === "cfg_b")).toBe(true);
});

it("escapes filter values and drops ones outside the fixed lists", async () => {
	await List.GET(keyed("/api/provenance?agent=x'%20OR%201=1--&actionType=drop_table&privilege=godmode"));
	const q = queries[0];
	expect(q).toContain("agent = 'x\\' OR 1=1--'");
	expect(q).not.toContain("drop_table");
	expect(q).not.toContain("godmode");
});

it("refuses a key whose creator may not read provenance, and an export without the export permission", async () => {
	asKey(["inventory.read"]);
	expect((await List.GET(keyed("/api/provenance"))).status).toBe(403);
	asKey(["provenance.read"]);
	expect((await Export.GET(keyed("/api/provenance/export?format=csv"))).status).toBe(403);
	expect(queries).toEqual([]);
});

it("refuses malformed ids and windows before reading anything", async () => {
	expect((await RecordRoute.GET(keyed("/api/provenance/record?id=../../etc"))).status).toBe(400);
	expect((await SessionRoute.GET(keyed("/api/provenance/session?id=a'b"))).status).toBe(400);
	expect((await List.GET(keyed("/api/provenance?start=2026-09-02&end=2026-09-01"))).status).toBe(400);
	expect((await Export.GET(keyed("/api/provenance/export?format=xml"))).status).toBe(400);
	expect(queries).toEqual([]);
});

it("returns one record with every field, and 404 for one not in this environment", async () => {
	const ok = await RecordRoute.GET(keyed(`/api/provenance/record?id=${ROW.record_id}`));
	expect(ok.status).toBe(200);
	expect((await ok.json()).data.record).toMatchObject({ recordId: ROW.record_id, recordHash: ROW.record_hash });
	mocked(intelligenceDataCollector).mockResolvedValue({ data: [] });
	expect((await RecordRoute.GET(keyed(`/api/provenance/record?id=${"a".repeat(32)}`))).status).toBe(404);
});

it("rolls a session up: steps in order and what they cost", async () => {
	const response = await SessionRoute.GET(keyed("/api/provenance/session?id=sess-1"));
	expect(response.status).toBe(200);
	const { data } = await response.json();
	expect(data.steps).toHaveLength(1);
	expect(data.totals).toMatchObject({ actions: 1, succeeded: 1, costUsd: 0.5 });
});

it("exports CSV and JSON as evidence, recorded as data access", async () => {
	const csv = await Export.GET(keyed("/api/provenance/export?format=csv"));
	expect(csv.status).toBe(200);
	const text = await csv.text();
	expect(text.split("\r\n")[0]).toContain("record_id,occurred_at");
	expect(text).toContain("[password:fp_01234567]");
	expect(text).toContain("human:ana > agent:claude-code");
	const json = await Export.GET(keyed("/api/provenance/export?format=json"));
	const body = JSON.parse(await json.text());
	expect(body.records).toHaveLength(1);
	expect(body.costPerOutcome).toMatchObject({ costOfAutonomyUsd: 2, successfulActions: 3, failedOrDeniedActions: 1, wastedCostUsd: 0.5, ticketsLinked: false });
	expect(body.costPerOutcome.pullRequests).toEqual({ merged: 1, costUsd: 2, costPerMergedPullRequestUsd: 2 });
	expect(mocked(writeAuditEvent).mock.calls.map(([e]) => e.action)).toEqual(["provenance.export", "provenance.export"]);
});

it("works out the cost of outcomes", async () => {
	const response = await Cost.GET(keyed("/api/provenance/cost"));
	const { data } = await response.json();
	expect(data).toMatchObject({ costPerSuccessfulActionUsd: 0.666667, byOutcome: [{ outcome: "merged", sessions: 1, costUsd: 2, costPerSessionUsd: 2 }] });
});
