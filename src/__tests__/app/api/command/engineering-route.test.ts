/**
 * @jest-environment node
 */

// SHIELD: Engineering command center — GET /api/command/engineering and its
// logs: the permission each route asks, 400 on bad input, the caller placed
// in their own organization's project and environment (never one named in
// the request), each section only where the role allows its page, the data
// mapping of every section, and the shared short cache.

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		uptimeMonitor: { findMany: jest.fn() },
		uptimeCheck: { groupBy: jest.fn() },
		serviceLevelObjective: { findMany: jest.fn() },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return { AlertError, alertScope: jest.fn() };
});
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: jest.fn(() => true), holdsModule: jest.fn(async () => true) }));
jest.mock("@/lib/apm/read", () => ({ query: jest.fn() }));
jest.mock("@/lib/infrastructure/read", () => ({ read: jest.fn() }));
jest.mock("@/lib/external-apis/read", () => ({ readExternalApis: jest.fn() }));
jest.mock("@/lib/problems/store", () => ({ listProblems: jest.fn() }));
jest.mock("@/lib/incidents/store", () => ({ listIncidents: jest.fn() }));
jest.mock("@/lib/alerts/service", () => ({ alertsOverview: jest.fn() }));
jest.mock("@/lib/issues/store", () => ({ listIssues: jest.fn() }));
jest.mock("@/lib/slo/store", () => ({ toSloView: (row: Record<string, unknown>) => row }));
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn() }));
jest.mock("@/lib/platform/ai-code/repo-posture-store", () => ({ listRepoPostures: jest.fn() }));
jest.mock("@/lib/platform/ai-code/queries", () => ({ listCostFindings: jest.fn() }));
jest.mock("@/lib/platform/llm/cost", () => ({ getCostByApplication: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET as SUMMARY } from "@/app/api/command/engineering/route";
import { GET as LOGS } from "@/app/api/command/engineering/logs/route";
import { withRouteAccess } from "@/lib/access/route-access";
import prisma from "@/lib/prisma";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { AlertError, alertScope } from "@/lib/alerts/scope";
import { holdsModule } from "@/lib/modules/entitlements";
import { query as tracesQuery } from "@/lib/apm/read";
import { read as metricsRead } from "@/lib/infrastructure/read";
import { readExternalApis } from "@/lib/external-apis/read";
import { listProblems } from "@/lib/problems/store";
import { listIncidents } from "@/lib/incidents/store";
import { alertsOverview } from "@/lib/alerts/service";
import { listIssues } from "@/lib/issues/store";
import { connectorReadDataCollector } from "@/lib/platform/common";
import { listRepoPostures } from "@/lib/platform/ai-code/repo-posture-store";
import { listCostFindings } from "@/lib/platform/ai-code/queries";
import { getCostByApplication } from "@/lib/platform/llm/cost";
import { codeCache, logsCache, nowCache } from "@/lib/command/engineering/cache";
import { moduleForApiPath } from "@/lib/modules/routes";
import type { EngCodeSummary, EngLogs, EngNowSummary } from "@/lib/command/engineering/shared";

const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];
const principal = currentPrincipal as jest.Mock;
const scope = alertScope as jest.Mock;
const traces = tracesQuery as jest.Mock;
const metrics = metricsRead as jest.Mock;
const db = prisma as unknown as Record<string, Record<string, jest.Mock>>;

const SCOPE = { organisationId: "org-1", projectId: "proj-1", databaseConfigId: "cfg-prod-0001", userId: "u-1", canManage: true };
const ALL = ["command.read", "observability.read", "alerts.read", "alerts.manage", "logs.read", "costs.read", "ai_code.read"];
const NOW = Date.now();

type Handler = (r: Request) => Promise<Response>;
const call = (route: unknown, query = "", headers: Record<string, string> = {}) =>
	(route as Handler)(new Request(`http://localhost/api/command/engineering${route === LOGS ? "/logs" : ""}${query}`, { headers }));

function as(...permissions: string[]) {
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });
}

beforeEach(() => {
	jest.clearAllMocks();
	nowCache.clear();
	codeCache.clear();
	logsCache.clear();
	as(...ALL);
	scope.mockResolvedValue({ ...SCOPE });
	(holdsModule as jest.Mock).mockResolvedValue(true);
	traces.mockImplementation(async (_tenant: string, q: { sql: string }) => {
		if (q.sql.includes("toStartOfInterval")) return [{ at: NOW - 60_000, requests: 100, errors: 2, p95: 180 }, { at: NOW, requests: 120, errors: 9, p95: 420 }];
		if (q.sql.includes("SpanName AS operation")) return [{ service: "checkout", operation: "POST /pay", requests: 40, errors: 4, latency: [900, 1500] }];
		if (q.sql.includes("service.version")) return [{ service: "checkout", version: "2.4.1", firstSeen: NOW - 30_000, requests: 50, errors: 5 }];
		return [
			{ service: "checkout", environment: "production", cluster: "default", requests: 1000, errors: 80, latency: [50, 400, 900], satisfied: 800, tolerating: 100, lastSeen: NOW },
			{ service: "catalog", environment: "production", cluster: "default", requests: 3000, errors: 3, latency: [20, 90, 200], satisfied: 2990, tolerating: 10, lastSeen: NOW },
		];
	});
	metrics.mockImplementation(async (_tenant: string, q: { params: Record<string, unknown> }) => {
		const names = JSON.stringify(q.params);
		if (names.includes("memory")) return [{ entity: "node-a", services: ["checkout"], value: 0.95 }];
		return [{ entity: "node-a", services: ["checkout"], value: 0.5 }, { entity: "node-b", services: ["catalog"], value: 0.2 }];
	});
	(readExternalApis as jest.Mock).mockResolvedValue({
		hosts: [
			{ host: "api.stripe.com", kind: "api", provider: "", calls: 30, errorRate: 0.1, p95: 300, services: ["checkout"], cost: { amount: 1.5, basis: "rate", estimated: true } },
			{ host: "api.openai.com", kind: "ai", provider: "openai", calls: 10, errorRate: 0, p95: 900, services: ["assistant"], cost: { amount: 4.25, basis: "usage", estimated: true } },
		],
	});
	db.uptimeMonitor.findMany.mockResolvedValue([
		{ id: "mon-1", name: "Checkout health", service: "checkout", status: "down", downSince: new Date(NOW - 120_000), lastResponseMs: null },
		{ id: "mon-2", name: "Catalog health", service: "catalog", status: "up", downSince: null, lastResponseMs: 80 },
	]);
	db.uptimeCheck.groupBy.mockResolvedValue([
		{ monitorId: "mon-2", ok: true, _count: { _all: 99 } },
		{ monitorId: "mon-2", ok: false, _count: { _all: 1 } },
	]);
	db.serviceLevelObjective.findMany.mockResolvedValue([
		{ id: "slo-1", name: "Checkout availability", service: "checkout", snapshot: { status: "breached", burnRate: 4.2, at: new Date(NOW).toISOString() } },
		{ id: "slo-2", name: "Catalog latency", service: "catalog", snapshot: { status: "healthy", burnRate: 0.2 } },
	]);
	(listProblems as jest.Mock).mockResolvedValue({
		items: [{ id: "prob-1", title: "Checkout errors", severity: "critical", rootLabel: "checkout", signalCount: 3, lastSignalAt: new Date(NOW).toISOString(), acknowledgedAt: null }],
		counts: { open: 1, critical: 1, acknowledged: 0, closed: 0 },
	});
	(listIncidents as jest.Mock).mockResolvedValue({ items: [{ id: "inc-1", title: "Pager", service: "checkout", severity: "warning", status: "acknowledged", alertCount: 2, lastAlertAt: new Date(NOW).toISOString() }], counts: {} });
	(alertsOverview as jest.Mock).mockResolvedValue({ open: 1, critical: 0, latest: [{ id: "al-1", title: "Latency high", severity: "warning", status: "firing", firedAt: new Date(NOW).toISOString(), link: null }] });
	(listIssues as jest.Mock).mockResolvedValue({
		items: [
			{ id: "iss-new", title: "TypeError in pay", service: "checkout", count: 12, firstSeen: new Date(NOW - 3_600_000).toISOString(), lastSeen: new Date(NOW).toISOString(), regressedAt: null },
			{ id: "iss-old", title: "Old error", service: "catalog", count: 1, firstSeen: new Date(NOW - 9 * 86_400_000).toISOString(), lastSeen: new Date(NOW).toISOString(), regressedAt: null },
		],
		counts: {},
		canManage: true,
	});
	(listRepoPostures as jest.Mock).mockResolvedValue([
		{ connectorId: "c1", repoKey: "acme/shop", entry: { at: new Date(NOW).toISOString(), ok: true, posture: { dependencyAlerts: { enabled: true, securityUpdates: true, openCriticalHigh: 3 }, secretScanning: { enabled: true, pushProtection: true }, codeScanning: { analyses: 4, lastAnalysisAt: null, tools: [] }, protection: { protected: true }, codeowners: { present: true, errors: 0 } } } },
		{ connectorId: "c2", repoKey: "acme/docs", entry: { at: new Date(NOW).toISOString(), ok: true, posture: { dependencyAlerts: { enabled: true, securityUpdates: null, openCriticalHigh: 0 }, secretScanning: { enabled: false, pushProtection: null }, codeScanning: null, protection: { protected: true }, codeowners: null } } },
		{ connectorId: "c3", repoKey: "acme/infra", entry: { at: new Date(NOW).toISOString(), ok: false, message: "Token lacks access." } },
	]);
	(listCostFindings as jest.Mock).mockResolvedValue([{ repo_key: "acme/shop", file_path: "src/pay.ts", line: 12, cost_driver: "n_plus_one", severity: "high", title: "Query in a loop", committed_at: "2026-11-16 10:00:00" }]);
	(getCostByApplication as jest.Mock).mockResolvedValue({ err: null, data: [{ applicationName: "assistant", cost: 4.25 }, { applicationName: "checkout", cost: 0 }] });
	(connectorReadDataCollector as jest.Mock).mockResolvedValue({
		err: null,
		data: [{ row_id: "123456789", ts_ms: NOW, service: "checkout", level_text: "ERROR", level: "error", trace_id: "abc123", span_id: "def456", message: "payment failed for jane.doe@example.com\nretrying" }],
	});
});

describe("the routes' gates", () => {
	it("ask for the command center permission and belong to Observability (Engineering)", () => {
		expect(wrapCalls.map((c) => c[0])).toEqual(["command.read", "command.read"]);
		expect(moduleForApiPath("/api/command/engineering")).toBe("observability");
		expect(moduleForApiPath("/api/command/engineering/logs")).toBe("observability");
	});

	it("answer 400 for a bad part, window, level or service", async () => {
		expect((await call(SUMMARY, "?part=everything")).status).toBe(400);
		expect((await call(SUMMARY, "?window=30d")).status).toBe(400);
		expect((await call(LOGS, "?level=debug")).status).toBe(400);
		expect((await call(LOGS, "?window=2h")).status).toBe(400);
		expect((await call(LOGS, `?service=${encodeURIComponent("a\u0001b")}`)).status).toBe(400);
		expect((await call(LOGS, `?service=${"x".repeat(201)}`)).status).toBe(400);
		expect(scope).not.toHaveBeenCalled();
	});

	it("refuse a session whose project is another organization's", async () => {
		scope.mockRejectedValue(new AlertError("You do not have access to this project.", 403));
		const res = await call(SUMMARY, "?part=now");
		expect(res.status).toBe(403);
		expect(traces).not.toHaveBeenCalled();
		const logs = await call(LOGS);
		expect(logs.status).toBe(403);
		expect(connectorReadDataCollector).not.toHaveBeenCalled();
	});

	it("refuse when the caller's organization is not the scope's", async () => {
		principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-2", permissions: new Set(ALL) });
		expect((await call(SUMMARY, "?part=now")).status).toBe(403);
		expect(traces).not.toHaveBeenCalled();
	});

	it("reads only the session's own config, whatever the request names", async () => {
		await call(SUMMARY, "?part=now&project=proj-other&config=cfg-other");
		for (const c of traces.mock.calls) expect(c[0]).toBe("cfg-prod-0001");
		for (const c of metrics.mock.calls) expect(c[0]).toBe("cfg-prod-0001");
	});

	it("keep logs from a role without the Logs permission", async () => {
		as("command.read", "observability.read");
		const res = await call(LOGS);
		expect(res.status).toBe(403);
		expect(connectorReadDataCollector).not.toHaveBeenCalled();
	});
});

describe("now: how it runs, how it performs, what would cause issues", () => {
	const now = async (query = "?part=now&window=1h") => {
		const res = await call(SUMMARY, query);
		expect(res.status).toBe(200);
		expect(res.headers.get("Cache-Control")).toBe("private, no-store");
		return ((await res.json()) as { data: EngNowSummary }).data;
	};

	it("maps services with their RED figures, checks and deploys, worst first", async () => {
		const data = await now();
		const [first, second] = data.health!.services;
		expect(first.service).toBe("checkout");
		expect(first.status).toBe("critical");
		expect(first.errorRate).toBeCloseTo(0.08);
		expect(first.p95).toBe(400);
		expect(first.uptime).toEqual({ up: 0, down: 1, unknown: 0 });
		expect(first.deploy).toEqual({ version: "2.4.1", at: NOW - 30_000 });
		expect(second).toMatchObject({ service: "catalog", status: "ok", uptime: { up: 1, down: 0, unknown: 0 } });
		expect(data.health!.totals).toMatchObject({ services: 2, requests: 4000, degraded: 1, p95: 420 });
		expect(data.health!.monitors.find((m) => m.id === "mon-2")!.uptime24h).toBeCloseTo(0.99);
		expect(data.health!.deploys).toEqual([{ service: "checkout", version: "2.4.1", at: NOW - 30_000, requests: 50, errorRate: 0.1 }]);
	});

	it("maps the trend, slowest endpoints, hosts and external APIs without their costs", async () => {
		const data = await now();
		const p = data.performance!;
		expect(p.series).toHaveLength(2);
		expect(p.endpoints[0]).toEqual({ service: "checkout", operation: "POST /pay", requests: 40, errorRate: 0.1, p95: 900, p99: 1500 });
		expect(p.hosts[0]).toMatchObject({ name: "node-a", cpu: 0.5, memory: 0.95, status: "critical" });
		expect(p.hosts[1]).toMatchObject({ name: "node-b", status: "ok" });
		expect(p.externalApis[0]).toEqual({ host: "api.stripe.com", kind: "api", provider: "", calls: 30, errorRate: 0.1, p95: 300, services: ["checkout"] });
		expect(JSON.stringify(p)).not.toContain("cost");
		expect((readExternalApis as jest.Mock).mock.calls[0][0]).toMatchObject({ databaseConfigId: "cfg-prod-0001", canSeeCosts: false });
	});

	it("lists what would cause issues, open and critical first, with acknowledge where the role may", async () => {
		const data = await now();
		const r = data.risks!;
		const kinds = r.signals.map((s) => `${s.kind}:${s.id}`);
		expect(kinds).toEqual(expect.arrayContaining(["problem:prob-1", "incident:inc-1", "alert:al-1", "slo:slo-1", "issue:iss-new", "uptime:mon-1", "saturation:node-a"]));
		expect(kinds).not.toContain("slo:slo-2");
		expect(kinds).not.toContain("issue:iss-old");
		expect(r.signals[r.signals.length - 1].kind).toBe("incident");
		expect(r.signals.find((s) => s.kind === "problem")).toMatchObject({ actions: ["acknowledge"], href: "/telemetry/problems/prob-1" });
		expect(r.signals.find((s) => s.kind === "incident")).toMatchObject({ acknowledged: true, actions: [] });
		expect(r.counts).toMatchObject({ problems: 1, incidents: 1, alerts: 1, slos: 1, issues: 1, uptime: 1, saturation: 1 });
		for (const s of r.signals) if (s.href) expect(s.href.startsWith("/telemetry/") || s.href.startsWith("/alerts")).toBe(true);
	});

	it("offers no acknowledge to a role that cannot manage alerts", async () => {
		scope.mockResolvedValue({ ...SCOPE, canManage: false });
		const data = await now();
		expect(data.risks!.signals.every((s) => s.actions.length === 0)).toBe(true);
	});

	it("leaves out each section the role does not reach, and never reads for it", async () => {
		as("command.read", "alerts.read");
		const data = await now();
		expect(data.health).toBeNull();
		expect(data.performance).toBeNull();
		expect(data.denied).toEqual(["health", "performance"]);
		expect(traces).not.toHaveBeenCalled();
		expect(metrics).not.toHaveBeenCalled();
		expect(data.risks!.signals.map((s) => s.kind).sort()).toEqual(["alert", "incident", "problem"]);
	});

	it("names a part that fails and still answers the rest", async () => {
		metrics.mockRejectedValue(new Error("boom"));
		const data = await now();
		expect(data.partial).toEqual(["hosts"]);
		expect(data.performance!.hosts).toEqual([]);
		expect(data.health!.services).toHaveLength(2);
	});

	it("reports a new environment as having no data to set up", async () => {
		traces.mockResolvedValue([]);
		metrics.mockResolvedValue([]);
		db.uptimeMonitor.findMany.mockResolvedValue([]);
		const data = await now();
		expect(data.setup).toMatchObject({ traces: false, infrastructure: false, uptime: false });
		expect(data.health!.services).toEqual([]);
	});

	it("shares one read per environment and window for a few seconds", async () => {
		await now();
		const reads = traces.mock.calls.length;
		expect(reads).toBe(4);
		await now();
		expect(traces.mock.calls.length).toBe(reads);
		await now("?part=now&window=6h");
		expect(traces.mock.calls.length).toBe(reads * 2);
	});
});

describe("code: repositories and what code costs", () => {
	const code = async () => {
		const res = await call(SUMMARY, "?part=code&window=24h", { "x-shield360-environment": "production" });
		expect(res.status).toBe(200);
		return ((await res.json()) as { data: EngCodeSummary }).data;
	};

	it("ranks repositories by what needs fixing, from GitHub's own figures", async () => {
		const data = await code();
		expect(data.code!.repos.map((r) => [r.repoKey, r.status])).toEqual([
			["acme/shop", "critical"],
			["acme/docs", "warning"],
			["acme/infra", "unknown"],
		]);
		expect(data.code!.repos[0]).toMatchObject({ criticalHigh: 3, secretScanning: "push_protection", codeowners: true });
		expect(data.code!.repos[2].readError).toBe("Token lacks access.");
		expect(data.code!.totals).toEqual({ repos: 3, criticalHigh: 3, withoutSecretScanning: 1, unread: 1 });
		expect(listRepoPostures).toHaveBeenCalledWith("proj-1", expect.any(String));
	});

	it("labels every cost as estimated and leaves out zero rows", async () => {
		const data = await code();
		expect(data.cost!.aiByApp).toEqual([{ app: "assistant", amount: 4.25 }]);
		expect(data.cost!.externalApis).toEqual([
			{ host: "api.openai.com", amount: 4.25, basis: "usage" },
			{ host: "api.stripe.com", amount: 1.5, basis: "rate" },
		]);
		expect(data.cost!.codeFindings![0]).toMatchObject({ repoKey: "acme/shop", driver: "n_plus_one", severity: "high" });
		expect((getCostByApplication as jest.Mock).mock.calls[0][0]).toMatchObject({ databaseConfigId: "cfg-prod-0001" });
		expect((listCostFindings as jest.Mock).mock.calls[0][0]).toBe("cfg-prod-0001");
	});

	it("shows no repositories or costly code without the Developer module", async () => {
		(holdsModule as jest.Mock).mockResolvedValue(false);
		const data = await code();
		expect(data.code).toBeNull();
		expect(data.cost!.codeFindings).toBeNull();
		expect(data.denied).toEqual(["code"]);
		expect(listRepoPostures).not.toHaveBeenCalled();
		expect(listCostFindings).not.toHaveBeenCalled();
	});

	it("shows no money to a role without costs", async () => {
		as("command.read", "observability.read", "ai_code.read");
		const data = await code();
		expect(data.cost!.aiByApp).toBeNull();
		expect(data.cost!.externalApis).toBeNull();
		expect(getCostByApplication).not.toHaveBeenCalled();
		expect(readExternalApis).not.toHaveBeenCalled();
	});
});

describe("logs", () => {
	it("returns the newest records, one line each, masked, with the explorer's row id", async () => {
		const res = await call(LOGS, "?window=15m&level=error&service=checkout");
		expect(res.status).toBe(200);
		const data = ((await res.json()) as { data: EngLogs }).data;
		expect(data.items).toHaveLength(1);
		const item = data.items[0];
		expect(item).toMatchObject({ id: "123456789", service: "checkout", level: "error", traceId: "abc123", spanId: "def456" });
		expect(item.message).not.toContain("jane.doe@example.com");
		expect(item.message).not.toContain("\n");
		const [args, , tenant] = (connectorReadDataCollector as jest.Mock).mock.calls[0];
		expect(tenant).toBe("cfg-prod-0001");
		expect(args.query).not.toContain("checkout");
		expect(Object.values(args.query_params)).toContain("checkout");
		expect(args.query).toMatch(/LIMIT \d+/);
	});
});
