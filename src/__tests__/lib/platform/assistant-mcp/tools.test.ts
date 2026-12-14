/**
 * @jest-environment node
 *
 * SHIELD: Shield360 MCP server — each tool: it reads through the library the
 * screen's route uses, always in the caller's own scope (never an id from its
 * arguments), refuses hostile input before any read, keeps reads bounded and
 * answers small, and leaves out content the screens would not show.
 */
import { readFileSync, existsSync } from "fs";
import { join } from "path";

jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => null) }));
jest.mock("@/lib/apm/read", () => ({ servicesOverview: jest.fn(), serviceDetail: jest.fn(), query: jest.fn() }));
jest.mock("@/lib/problems/store", () => ({ listProblems: jest.fn(), problemDetail: jest.fn() }));
jest.mock("@/lib/platform/analyst/service", () => ({ runAnalystTask: jest.fn() }));
jest.mock("@/lib/platform/analyst/privacy", () => ({ revealText: jest.fn() }));
jest.mock("@/lib/platform/logs/read", () => ({ getLogs: jest.fn() }));
jest.mock("@/lib/platform/chat/rex-panel-gate", () => ({ rexContentAllowed: jest.fn(async () => false) }));
jest.mock("@/lib/slo/store", () => ({ listSlos: jest.fn(), sloDetail: jest.fn() }));
jest.mock("@/lib/command/projects", () => ({ commandProjects: jest.fn() }));
jest.mock("@/lib/command/security", () => ({ getCommandSecurity: jest.fn() }));
jest.mock("@/lib/platform/spend/app-cost", () => ({ readAppUsage: jest.fn() }));
jest.mock("@/lib/alerts/service", () => ({ listAlerts: jest.fn(), listRules: jest.fn() }));
jest.mock("@/lib/resources/read", () => ({ resourceOf: jest.fn() }));

import { ASSISTANT_TOOLS, TRACE_MAX_SPANS, buildTraceQuery, summarizeTrace, toolNamed, type ToolContext } from "@/lib/platform/assistant-mcp/tools";
import { ToolError } from "@/lib/platform/assistant-mcp/args";
import { isDeclared } from "@/lib/rbac/catalog";
import { moduleForApiPath } from "@/lib/modules/routes";
import { query, serviceDetail, servicesOverview } from "@/lib/apm/read";
import { listProblems, problemDetail } from "@/lib/problems/store";
import { getLogs } from "@/lib/platform/logs/read";
import { rexContentAllowed } from "@/lib/platform/chat/rex-panel-gate";
import { listSlos, sloDetail } from "@/lib/slo/store";
import { commandProjects } from "@/lib/command/projects";
import { getCommandSecurity } from "@/lib/command/security";
import { readAppUsage } from "@/lib/platform/spend/app-cost";
import { listAlerts, listRules } from "@/lib/alerts/service";
import { resourceOf } from "@/lib/resources/read";
import { AlertError } from "@/lib/alerts/scope";

const mocked = (fn: unknown) => fn as jest.Mock;
const NOW = new Date("2026-11-10T12:00:00Z");
const SCOPE = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", userId: "user_a", canManage: false };
const ctx: ToolContext = { request: new Request("https://app.example/api/assistant/mcp", { method: "POST" }), scope: SCOPE, now: NOW };
/** Ids a hostile assistant might add to reach another project; every tool must ignore them. */
const FOREIGN = { databaseConfigId: "cfg_b", projectId: "proj_b", organisationId: "org_b", tenantId: "cfg_b" };

const run = (name: string, args: Record<string, unknown> = {}) => toolNamed(name)!.run(ctx, args);
const rejectsInput = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ToolError);

beforeEach(() => jest.clearAllMocks());

describe("every tool", () => {
	const API_ROOT = join(__dirname, "../../../../app/api");

	it.each(ASSISTANT_TOOLS.map((t) => [t.name, t] as const))("%s asks what its screen's route asks", (_name, tool) => {
		expect(isDeclared(tool.access)).toBe(true);
		expect(moduleForApiPath(tool.path)).not.toBeNull();
		const file = join(API_ROOT, tool.path.replace(/^\/api\//, ""), "route.ts");
		expect(existsSync(file)).toBe(true);
		expect(readFileSync(file, "utf8")).toContain(`withRouteAccess("${tool.access}"`);
		expect(tool.description.length).toBeLessThan(600);
	});

	it("declares no permission literal and no write tool", () => {
		for (const tool of ASSISTANT_TOOLS) {
			expect(tool.access).not.toMatch(/:/);
			expect(tool.access).toMatch(/\.read$/);
			expect(tool.name).not.toMatch(/create|update|delete|ack|set|write/);
		}
	});
});

describe("list_services / get_service", () => {
	const services = Array.from({ length: 150 }, (_, i) => ({ service: `svc-${i}`, environment: "prod", agentKey: "k", requests: i, perSecond: i / 60, errorRate: (150 - i) / 1000, p50: 1, p95: i % 7, p99: 9, apdex: 0.9, lastSeen: NOW.getTime(), telemetrySource: "sdk" }));

	it("reads the caller's environment only and caps the list", async () => {
		mocked(servicesOverview).mockResolvedValue({ range: "1h", services });
		const out: any = await run("list_services", { ...FOREIGN, limit: 5, sort: "errors" });
		expect(servicesOverview).toHaveBeenCalledWith("cfg_a", "1h", NOW);
		expect(out.services).toHaveLength(5);
		expect(out.services[0].service).toBe("svc-0");
		expect(out.moreServices).toBe(145);
	});

	it.each([[{ range: "1y" }], [{ limit: 1000 }], [{ limit: "5; DROP" }], [{ sort: "name" }]])("refuses %j before reading", async (args) => {
		await rejectsInput(run("list_services", args));
		expect(servicesOverview).not.toHaveBeenCalled();
	});

	it("leaves exception messages out of a service's error groups", async () => {
		mocked(serviceDetail).mockResolvedValue({
			service: "checkout",
			range: "1h",
			bucketSec: 60,
			series: Array.from({ length: 60 }, (_, i) => ({ at: NOW.getTime() - (60 - i) * 60_000, requests: 10, errorRate: 0.1, p50: 1, p95: i, p99: 2 })),
			operations: [],
			databases: [],
			externals: [],
			errors: [{ operation: "POST /pay", type: "CardError", message: "card 4111111111111111 declined for jane@example.com", count: 3, lastSeen: NOW.getTime(), traceId: "a".repeat(32), spanId: "b" }],
			histogram: [],
			deploys: [],
			partial: [],
		});
		const out: any = await run("get_service", { service: "checkout", ...FOREIGN });
		expect(serviceDetail).toHaveBeenCalledWith("cfg_a", "checkout", "1h", NOW);
		expect(out.series.length).toBeLessThanOrEqual(24);
		expect(out.requests).toBe(600);
		expect(JSON.stringify(out)).not.toMatch(/4111|jane@/);
		expect(out.errorGroups[0]).toMatchObject({ type: "CardError", count: 3, exampleTraceId: "a".repeat(32) });
	});

	it("refuses a service name with control characters", async () => {
		await rejectsInput(run("get_service", { service: "checkout\n' OR 1=1" }));
		await rejectsInput(run("get_service", {}));
		expect(serviceDetail).not.toHaveBeenCalled();
	});
});

describe("problems", () => {
	it("filters by service over the caller's problems", async () => {
		const p = (id: string, root: string, affected: string[]) => ({ id, status: "open", title: "t", severity: "critical", rootNode: root, rootLabel: root, signalCount: 1, affectedNodes: affected, affectedServices: 1, failedRequests: 0, incidentId: null, startedAt: "", lastSignalAt: "", closedAt: null, acknowledgedAt: null, acknowledgedByEmail: "ops@example.com" });
		mocked(listProblems).mockResolvedValue({ items: [p("1", "service:checkout", []), p("2", "database:pg", ["service:checkout"]), p("3", "service:cart", [])], counts: { open: 3, critical: 3, acknowledged: 0, closed: 0 } });
		const out: any = await run("list_problems", { service: "checkout", ...FOREIGN });
		expect(listProblems).toHaveBeenCalledWith(SCOPE, "open");
		expect(out.problems.map((x: any) => x.id)).toEqual(["1", "2"]);
		expect(JSON.stringify(out)).not.toContain("ops@example.com");
	});

	it("reads one problem in scope and says not found for another project's id", async () => {
		await rejectsInput(run("get_problem", { problem_id: "../../etc" }));
		mocked(problemDetail).mockRejectedValue(new AlertError("Problem not found.", 404));
		await expect(run("get_problem", { problem_id: "prob_b" })).rejects.toThrow(/No problem with that id/);
		expect(problemDetail).toHaveBeenCalledWith(SCOPE, "prob_b");
	});
});

describe("get_trace", () => {
	it("binds the id, bounds the time and LIMITs the read", () => {
		const q = buildTraceQuery("ab".repeat(16), { since: new Date(0), until: NOW });
		expect(q.sql).not.toContain("abab");
		expect(Object.values(q.params)).toContain("ab".repeat(16));
		expect(q.sql).toMatch(/Timestamp >= .*Timestamp <= /s);
		expect(q.sql).toContain(`LIMIT ${TRACE_MAX_SPANS + 1}`);
		expect(q.sql).not.toMatch(/db\.statement|url\.full|gen_ai\.prompt|gen_ai\.completion|Events|StatusMessage/);
	});

	it.each([["' OR 1=1 --"], ["abc"], ["g".repeat(32)], [123]])("refuses trace id %p before reading", async (traceId) => {
		await rejectsInput(run("get_trace", { trace_id: traceId }));
		expect(query).not.toHaveBeenCalled();
	});

	it("refuses an `at` older than 30 days or in the future", async () => {
		await rejectsInput(run("get_trace", { trace_id: "a".repeat(32), at: "2020-01-01T00:00:00Z" }));
		await rejectsInput(run("get_trace", { trace_id: "a".repeat(32), at: "2027-01-01T00:00:00Z" }));
	});

	it("reads the caller's trace table in a day's window and summarizes it, capped", async () => {
		const rows = Array.from({ length: TRACE_MAX_SPANS + 1 }, (_, i) => ({ spanId: `s${i}`, parentSpanId: i ? "s0" : "", name: `op ${i}`, service: i % 2 ? "api" : "db", kind: "SPAN_KIND_SERVER", start: NOW.getTime() - 1000 + i, ms: i, status: i === 7 ? "STATUS_CODE_ERROR" : "STATUS_CODE_UNSET", route: "", httpStatus: "", db: "", rpc: "", model: "" }));
		mocked(query).mockResolvedValue(rows);
		const out: any = await run("get_trace", { trace_id: "A".repeat(32), ...FOREIGN });
		const [tenant, q] = mocked(query).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(Object.values(q.params)).toContain("a".repeat(32));
		const [since, until] = Object.values(q.params).filter((v) => typeof v === "number") as number[];
		expect(until - since).toBe(86_400_000);
		expect(out.spanCount).toBe(TRACE_MAX_SPANS);
		expect(out.moreSpans).toBe(true);
		expect(out.spans.length).toBe(120);
		expect(out.errorCount).toBe(1);
		expect(out.root.name).toBe("op 0");
		expect(out.slowestSpans[0].ms).toBe(TRACE_MAX_SPANS - 1);
	});

	it("says not found when the window holds no span", async () => {
		mocked(query).mockResolvedValue([]);
		await expect(run("get_trace", { trace_id: "a".repeat(32) })).rejects.toThrow(/No trace/);
	});

	it("summarizes a trace whose root is outside the read", () => {
		const out = summarizeTrace("t", [{ spanId: "x", parentSpanId: "missing", name: "n", service: "s", start: 1, ms: 2, status: "Error" }]);
		expect(out.root).toMatchObject({ name: "n", error: true });
	});
});

describe("search_logs", () => {
	const record = { Timestamp: "2026-11-10 11:59:00", SeverityText: "ERROR", ServiceName: "checkout", TraceId: "t", SpanId: "s", Body: `token=sk-live-abc ${"y".repeat(2000)}`, LogAttributes: { "user.email": "jane@example.com" }, ResourceAttributes: {} };

	it("reads at most a day, in the caller's environment, with bound filters", async () => {
		mocked(getLogs).mockResolvedValue({ err: null, records: [record], total: 1 });
		await run("search_logs", { service: "checkout", severities: ["warn", "error"], search: "timeout", trace_id: "A".repeat(32), minutes: 90, limit: 5, ...FOREIGN });
		const params = mocked(getLogs).mock.calls[0][0];
		expect(params.dbConfigId).toBe("cfg_a");
		expect(params.limit).toBe(5);
		expect(new Date(params.timeLimit.end).getTime() - new Date(params.timeLimit.start).getTime()).toBe(90 * 60_000);
		expect(params.selectedConfig).toEqual({ services: ["checkout"], severities: ["warn", "warning", "error", "err"], search: "timeout", traceIds: ["a".repeat(32)] });
	});

	it.each([[{ minutes: 2000 }], [{ limit: 51 }], [{ severities: ["loud"] }], [{ search: "a\u0000b" }], [{ search: "x".repeat(300) }], [{ until: "yesterday-ish" }]])("refuses %j before reading", async (args) => {
		await rejectsInput(run("search_logs", args));
		expect(getLogs).not.toHaveBeenCalled();
	});

	it("withholds bodies and attribute values unless the environment allows content", async () => {
		mocked(getLogs).mockResolvedValue({ err: null, records: [record], total: 1 });
		const out: any = await run("search_logs", {});
		expect(out.contentShown).toBe(false);
		expect(JSON.stringify(out)).not.toMatch(/sk-live|jane@example/);
		expect(out.lines[0]).toMatchObject({ bodyWithheld: true, attributeKeys: ["user.email"] });
	});

	it("clips bodies where content is allowed", async () => {
		mocked(rexContentAllowed).mockResolvedValueOnce(true);
		mocked(getLogs).mockResolvedValue({ err: null, records: [record], total: 1 });
		const out: any = await run("search_logs", {});
		expect(out.contentShown).toBe(true);
		expect(out.lines[0].body.length).toBeLessThanOrEqual(501);
	});

	it("turns a read error into a failure, not an answer", async () => {
		mocked(getLogs).mockResolvedValue({ err: "Code: 241 memory limit on host ch-1", records: [], total: 0 });
		await expect(run("search_logs", {})).rejects.toThrow("log read failed");
	});
});

describe("SLOs", () => {
	it("lists the caller's SLOs without free-text descriptions", async () => {
		mocked(listSlos).mockResolvedValue({ items: [{ id: "slo_1", name: "Checkout", description: "owner: jane@example.com", service: "checkout", indicator: "availability", latencyThresholdMs: null, uptimeMonitorId: null, target: 0.999, windowDays: 28, snapshot: { status: "breaching", sli: 0.99, budgetRemaining: -0.2, burnRate: 4, good: 1, total: 2, tiers: [], complete: true, at: "" }, lastError: null, refreshedAt: null, createdAt: "" }], canManage: false });
		const out: any = await run("list_slos", { service: "checkout", ...FOREIGN });
		expect(listSlos).toHaveBeenCalledWith(SCOPE, { service: "checkout" });
		expect(out.slos[0]).toMatchObject({ id: "slo_1", status: "breaching", budgetRemaining: -0.2, burnRate: 4 });
		expect(JSON.stringify(out)).not.toContain("jane@");
	});

	it("refuses a malformed SLO id and maps another project's to not found", async () => {
		await rejectsInput(run("get_slo", { slo_id: "'; --" }));
		expect(sloDetail).not.toHaveBeenCalled();
		mocked(sloDetail).mockRejectedValue(new AlertError("SLO not found.", 404));
		await expect(run("get_slo", { slo_id: "cmabcdefghijklmnopqrstuvw" })).rejects.toThrow(/No SLO with that id/);
	});
});

describe("security_events", () => {
	const source = (id: string) => ({ id, projectId: "proj_a", projectName: "A", environment: "prod" });
	it("narrows the summary to the key's own project and environment", async () => {
		mocked(commandProjects).mockResolvedValue([
			{ projectId: "proj_a", projectName: "A", sources: [source("cfg_a"), source("cfg_a2")], grants: new Set(["ai_security.read"]) },
			{ projectId: "proj_b", projectName: "B", sources: [{ ...source("cfg_b"), projectId: "proj_b" }], grants: new Set(["ai_security.read"]) },
		]);
		mocked(getCommandSecurity).mockResolvedValue({ window: "24h", generatedAt: "", rasp: null, aiSecurity: { events: 2, enforced: 1, byCheck: [], topApps: [{ app: "bot", projectId: "proj_a", projectName: "A", events: 2, enforced: 1 }] }, guard: null, analyst: null, feed: [{ id: "e1", type: "ai_security", app: "bot", projectId: "proj_a", projectName: "A", databaseConfigId: "cfg_a", environment: "prod", at: "", severity: "critical", title: "Jailbreak", link: "/x" }], byApp: [], byAppTruncated: false, byAppIncomplete: [], projects: [{ projectId: "proj_a", projectName: "A", environments: 1, status: "ok", partial: false, restricted: ["rasp"] }] });
		const out: any = await run("security_events", { window: "7d", ...FOREIGN });
		expect(commandProjects).toHaveBeenCalledWith("user_a", "org_a");
		const { projects, window } = mocked(getCommandSecurity).mock.calls[0][0];
		expect(window).toBe("7d");
		expect(projects).toHaveLength(1);
		expect(projects[0].projectId).toBe("proj_a");
		expect(projects[0].sources.map((s: any) => s.id)).toEqual(["cfg_a"]);
		expect(out.aiSecurity.topApps[0]).toEqual({ app: "bot", events: 2, enforced: 1 });
		expect(out.latest[0]).toEqual({ id: "e1", type: "ai_security", app: "bot", at: "", severity: "critical", title: "Jailbreak" });
		expect(out.restricted).toEqual(["rasp"]);
	});

	it("reads nothing when the key's environment is not one its creator may read", async () => {
		mocked(commandProjects).mockResolvedValue([{ projectId: "proj_a", projectName: "A", sources: [source("cfg_other")], grants: new Set() }]);
		const out: any = await run("security_events", {});
		expect(getCommandSecurity).not.toHaveBeenCalled();
		expect(out.feed).toEqual([]);
	});
});

describe("ai_spend", () => {
	it("groups the caller's priced usage and labels the measure", async () => {
		mocked(readAppUsage).mockResolvedValue([
			{ app: "bot", provider: "openai", model: "gpt-4o", vendor: "openai", amount: 2, calls: 3, tokens: 100 },
			{ app: "bot", provider: "anthropic", model: "claude", vendor: "anthropic", amount: 5, calls: 1, tokens: 50 },
			{ app: "search", provider: "openai", model: "gpt-4o", vendor: "openai", amount: 1, calls: 1, tokens: 10 },
		]);
		const out: any = await run("ai_spend", { group_by: "model", days: 3, ...FOREIGN });
		const [tenant, window] = mocked(readAppUsage).mock.calls[0];
		expect(tenant).toBe("cfg_a");
		expect(window.end.getTime() - window.start.getTime()).toBe(3 * 86_400_000);
		expect(out.measure).toMatch(/priced usage/);
		expect(out.totalUsd).toBe(8);
		expect(out.rows).toEqual([
			{ provider: "anthropic", model: "claude", amountUsd: 5, calls: 1, tokens: 50 },
			{ provider: "openai", model: "gpt-4o", amountUsd: 3, calls: 4, tokens: 110 },
		]);
	});

	it("refuses more than 30 days", async () => {
		await rejectsInput(run("ai_spend", { days: 31 }));
	});
});

describe("alerts", () => {
	it("reads the caller's inbox and rules without bodies or attributes", async () => {
		mocked(listAlerts).mockResolvedValue({ items: [{ id: "al1", kind: "span", severity: "critical", status: "firing", title: "Errors high", body: "query SELECT * FROM users WHERE email='jane@example.com'", link: null, ruleId: "r1", projectId: "proj_a", occurrences: 2, value: 0.5, attributes: { email: "jane@example.com" }, firedAt: "", lastSeenAt: "", resolvedAt: null, acknowledgedAt: null, acknowledgedByEmail: null, deliveries: { sent: 1, pending: 0, failed: 0 } }], nextCursor: null, counts: { open: 1, acknowledged: 0 } });
		mocked(listRules).mockResolvedValue([{ id: "r2", name: "quiet", type: "t", params: { webhook: "https://hooks.example/secret" }, severity: "info", enabled: true, firing: false, lastError: "boom at host", lastEvaluatedAt: null, lastValue: null }, { id: "r1", name: "Errors", type: "t", params: {}, severity: "critical", enabled: true, firing: true, lastEvaluatedAt: null, lastValue: 0.5 }]);
		const out: any = await run("alerts", { status: "all", severity: "critical", ...FOREIGN });
		expect(listAlerts).toHaveBeenCalledWith(SCOPE, { status: "all", severity: "critical", limit: 20 });
		expect(listRules).toHaveBeenCalledWith(SCOPE);
		expect(out.rules[0].id).toBe("r1");
		expect(JSON.stringify(out)).not.toMatch(/jane@|hooks\.example|boom at host/);
	});

	it("refuses an unknown status", async () => {
		await rejectsInput(run("alerts", { status: "deleted" }));
		expect(listAlerts).not.toHaveBeenCalled();
	});
});

describe("describe_resource", () => {
	it("checks the target as the infrastructure route does", async () => {
		await rejectsInput(run("describe_resource", { kind: "pod", name: "web-1" }));
		await rejectsInput(run("describe_resource", { kind: "vm", name: "x" }));
		await rejectsInput(run("describe_resource", { kind: "host", name: { $ne: 1 } }));
		expect(resourceOf).not.toHaveBeenCalled();
	});

	it("reads the caller's environment and caps the attributes", async () => {
		mocked(resourceOf).mockResolvedValue({
			target: { kind: "host", name: "web-1" },
			type: "host",
			resource: { id: "host.id=1", type: "host", label: "web-1", names: ["web-1"], identifiers: ["host.id=1"], sources: ["sdk"], attributes: Array.from({ length: 80 }, (_, i) => ({ key: `k${i}`, values: [{ value: "v".repeat(500), sources: ["sdk"] }], conflict: false })), services: ["api"], fragments: 1, lastSeen: null, matchedByName: false, ambiguous: false },
			others: [],
			since: "",
			until: "",
		});
		const out: any = await run("describe_resource", { kind: "host", name: "web-1", ...FOREIGN });
		expect(resourceOf).toHaveBeenCalledWith("cfg_a", { kind: "host", name: "web-1" }, NOW);
		expect(out.resource.attributes).toHaveLength(60);
		expect(out.resource.moreAttributes).toBe(20);
		expect(out.resource.attributes[0].values[0].length).toBeLessThanOrEqual(201);
	});
});
