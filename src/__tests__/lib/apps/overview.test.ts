/**
 * @jest-environment node
 *
 * SHIELD: app overview — one app's health. A part the role cannot read is not
 * read; a part that fails costs only that part; every value is bound, never
 * spliced into SQL; problems are the open ones rooted in this service; and
 * "needs a look" flags only what is actually off.
 */
jest.mock("@/lib/apm/read", () => ({ query: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/application-security/read", () => ({ readApplicationSecurity: jest.fn(), APP_SECURITY_PART_ACCESS: { runtime: "x.read", waf: "x.read", vulnerabilities: "x.read", code: "x.read", guard: "x.read" }, APP_SECURITY_AGENT_ACCESS: "agent_authorization.read" }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { problem: { findMany: jest.fn(), count: jest.fn() } } }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { query } from "@/lib/apm/read";
import { readApplicationSecurity } from "@/lib/application-security/read";
import { buildAppLogCountsQuery, readAppOverview } from "@/lib/apps/overview";
import { appAttention, type AppOverview } from "@/lib/apps/overview-shared";
import { dataCollector } from "@/lib/platform/common";
import prisma from "@/lib/prisma";

const SCOPE = { organisationId: "org_a", projectId: "p1", databaseConfigId: "cfg_a", userId: "u1" } as never;
const ALL = new Set(["observability.read", "logs.read", "compliance.dataprotection.view", "x.read"]);
const NOW = new Date("2026-11-17T12:00:00Z");
const traces = query as jest.Mock;
const logs = dataCollector as jest.Mock;
const problem = (prisma as unknown as { problem: { findMany: jest.Mock; count: jest.Mock } }).problem;

beforeEach(() => {
	jest.clearAllMocks();
	traces.mockImplementation(async (_t: string, q: { sql: string }) =>
		q.sql.includes("GROUP BY operation") ? [{ operation: "GET /pay", type: "Timeout", message: "upstream", count: 7 }] : [{ requests: 200, errors: 20, latency: [40, 900, 1500], satisfied: 150, tolerating: 30 }]
	);
	logs.mockResolvedValue({ data: [{ total: 1000, errors: 50, warnings: 80, previousErrors: 10 }] });
	problem.findMany.mockResolvedValue([{ id: "pr1", title: "Checkout errors", severity: "critical", startedAt: NOW }]);
	problem.count.mockResolvedValue(1);
	(readApplicationSecurity as jest.Mock).mockResolvedValue({ apps: [{ app: "checkout", waf: { status: "monitor" }, runtime: { status: "monitoring" }, guard: null, vulnerabilities: { open: 2, reappeared: 0 }, code: { open: 4, p1: 1, secrets: 0 } }] });
});

it("reads every part the role allows", async () => {
	const o = await readAppOverview(SCOPE, { permissions: ALL, auditor: false }, "checkout", "24h", NOW);
	expect(o.performance).toEqual({ state: "ok", data: expect.objectContaining({ requests: 200, errorRate: 0.1, p95: 900, topErrors: [{ operation: "GET /pay", type: "Timeout", message: "upstream", count: 7 }] }) });
	expect(o.logs).toEqual({ state: "ok", data: { total: 1000, errors: 50, warnings: 80, previousErrors: 10 } });
	expect(o.security).toEqual({ state: "ok", data: { waf: "monitor", runtime: "monitoring", guard: null, vulnerabilities: { open: 2, reappeared: 0 }, code: { open: 4, p1: 1, secrets: 0 } } });
	expect(problem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_a", projectId: "p1", databaseConfigId: "cfg_a", status: "open", rootNode: "service:checkout" } }));
});

it("does not read a part the role cannot see", async () => {
	const o = await readAppOverview(SCOPE, { permissions: new Set(["logs.read"]), auditor: false }, "checkout", "24h", NOW);
	expect(o.performance).toEqual({ state: "denied" });
	expect(o.security).toEqual({ state: "denied" });
	expect(o.problems).toEqual({ state: "denied" });
	expect(traces).not.toHaveBeenCalled();
	expect(readApplicationSecurity).not.toHaveBeenCalled();
	expect(o.logs.state).toBe("ok");
});

it("keeps the other parts when one fails", async () => {
	logs.mockResolvedValue({ err: "Timeout exceeded" });
	const o = await readAppOverview(SCOPE, { permissions: ALL, auditor: false }, "checkout", "24h", NOW);
	expect(o.logs).toEqual({ state: "error" });
	expect(o.performance.state).toBe("ok");
});

it("binds the app and the window in the log query", () => {
	const q = buildAppLogCountsQuery("x' OR 1=1 --", new Date(1000), new Date(3000), new Date(0));
	expect(q.query).not.toContain("OR 1=1");
	expect(q.query_params).toEqual({ app: "x' OR 1=1 --", since: 1000, until: 3000, before: 0 });
});

describe("appAttention", () => {
	const base = (over: Partial<AppOverview>): AppOverview => ({
		app: "a",
		range: "24h",
		generatedAt: "",
		performance: { state: "ok", data: { requests: 100, errorRate: 0.01, p95: 100, apdex: 0.9, previous: { requests: 100, errorRate: 0.01, p95: 100 }, topErrors: [] } },
		problems: { state: "ok", data: { open: 0, critical: 0, items: [] } },
		logs: { state: "ok", data: { total: 10, errors: 1, warnings: 0, previousErrors: 1 } },
		security: { state: "ok", data: { waf: "block", runtime: "blocking", guard: null, vulnerabilities: { open: 0, reappeared: 0 }, code: { open: 0, p1: 0, secrets: 0 } } },
		...over,
	});

	it("says nothing when all is well", () => {
		expect(appAttention(base({}))).toEqual([]);
	});

	it("flags problems, failing requests, slower p95, error-log spikes, vulnerabilities, urgent code and no protection", () => {
		const kinds = appAttention(
			base({
				problems: { state: "ok", data: { open: 2, critical: 1, items: [] } },
				performance: { state: "ok", data: { requests: 100, errorRate: 0.08, p95: 300, apdex: 0.5, previous: { requests: 100, errorRate: 0.01, p95: 100 }, topErrors: [] } },
				logs: { state: "ok", data: { total: 500, errors: 40, warnings: 0, previousErrors: 5 } },
				security: { state: "ok", data: { waf: "none", runtime: "not_reporting", guard: null, vulnerabilities: { open: 3, reappeared: 0 }, code: { open: 1, p1: 1, secrets: 0 } } },
			})
		).map((a) => a.kind);
		expect(kinds).toEqual(["problems", "errors", "latency", "vulnerabilities", "code", "unprotected", "logs"]);
	});

	it("ignores parts it could not read", () => {
		expect(appAttention(base({ performance: { state: "denied" }, security: { state: "error" } }))).toEqual([]);
	});
});
