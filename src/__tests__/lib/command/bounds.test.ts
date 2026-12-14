/**
 * @jest-environment node
 */

// SHIELD: Command — the bounds on one request: how a listed config is read
// (reader login, tenant predicate, read-only, cancellable), the shared limiter
// across projects and environments, timed-out projects stopping their reads,
// and the organisation-wide alerts under the same timeout.

const mockQuery = jest.fn();
const mockPoolUsers: string[] = [];
jest.mock("@/lib/platform/clickhouse/clickhouse-client", () => ({
	__esModule: true,
	default: (config: { id: string; username: string }) => ({
		acquire: async () => ({
			query: (args: unknown) => {
				mockPoolUsers.push(config.username);
				return mockQuery(config.id, args);
			},
		}),
		release: jest.fn(),
	}),
}));
jest.mock("@/lib/tenancy/read-credentials", () => ({
	readerConfigFor: jest.fn(async (config: Record<string, unknown>) => ({ ...config, username: "reader" })),
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(() => {
		throw new Error("the command view must not use the session-pinned collector");
	}),
	connectorReadDataCollector: jest.fn(() => {
		throw new Error("the command view must not use the session-pinned collector");
	}),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
// SHIELD: Command center — the protection status reads each environment's runtime protection settings.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { raspSetting: { findMany: jest.fn(async () => []) } } }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/alerts/service", () => ({ firingAlertsByService: jest.fn() }));
jest.mock("@/lib/incidents/store", () => ({ openIncidentsByService: jest.fn() }));
jest.mock("@/lib/uptime/store", () => ({ monitorStatusByService: jest.fn() }));
jest.mock("@/lib/issues/store", () => ({ issueCountsByService: jest.fn() }));
jest.mock("@/lib/platform/analyst/findings", () => ({
	...jest.requireActual("@/lib/platform/analyst/findings"),
	openFindingsForCommand: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readConfig, ReadLimiter } from "@/lib/command/clickhouse";
import { getCommandOverview } from "@/lib/command/overview";
import { getCommandSecurity } from "@/lib/command/security";
import type { CommandProject } from "@/lib/command/projects";
import type { TrafficSource } from "@/lib/platform/traffic/organisation";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { firingAlertsByService } from "@/lib/alerts/service";
import { openIncidentsByService } from "@/lib/incidents/store";
import { monitorStatusByService } from "@/lib/uptime/store";
import { issueCountsByService } from "@/lib/issues/store";
import { openFindingsForCommand } from "@/lib/platform/analyst/findings";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function source(id: string, projectId: string): TrafficSource {
	return { id, projectId, projectName: projectId, environment: "production", isCurrentProject: false, config: { id, metricsTable: "" } as never };
}

function project(projectId: string, envs: number, grants: string[]): CommandProject {
	return {
		projectId,
		projectName: projectId,
		sources: Array.from({ length: envs }, (_, i) => source(`cfg-${projectId}-env${i}`, projectId)),
		grants: new Set(grants),
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	mockPoolUsers.length = 0;
	mockQuery.mockImplementation(async () => ({ json: async () => [] }));
	(firingAlertsByService as jest.Mock).mockResolvedValue({ total: 0, byService: new Map(), truncated: false });
	(openIncidentsByService as jest.Mock).mockResolvedValue(new Map());
	(monitorStatusByService as jest.Mock).mockResolvedValue(new Map());
	(issueCountsByService as jest.Mock).mockResolvedValue(new Map());
	(openFindingsForCommand as jest.Mock).mockResolvedValue({ bySeverity: { critical: 0, warning: 0, info: 0 }, latest: [] });
});

describe("readConfig", () => {
	const src = source("cfg-aaaaaaaaaaaa", "p-1");
	const context = () => ({ signal: new AbortController().signal, limiter: new ReadLimiter(2) });

	it("reads the listed config on its reader login, read-only, bounded and cancellable", async () => {
		mockQuery.mockResolvedValueOnce({ json: async () => [{ a: 1 }] });
		const rows = await readConfig(src, `SELECT 1 FROM t WHERE ${tenantPredicate(src.id)}`, context(), { tenant: true, params: { p0: 1 } });
		expect(rows).toEqual([{ a: 1 }]);
		expect(mockPoolUsers).toEqual(["reader"]);
		expect(mockQuery).toHaveBeenCalledWith(src.id, expect.objectContaining({
			query_params: { p0: 1 },
			clickhouse_settings: expect.objectContaining({ readonly: "1", max_execution_time: expect.any(Number) }),
			abort_signal: expect.any(AbortSignal),
		}));
	});

	it("refuses a collector query without the config's tenant predicate", async () => {
		await expect(readConfig(src, `SELECT 1 FROM t WHERE ${tenantPredicate("cfg-bbbbbbbbbbbb")}`, context(), { tenant: true })).rejects.toThrow(/tenant/);
		expect(mockQuery).not.toHaveBeenCalled();
	});

	it("reads a missing table as empty and hides what the driver said", async () => {
		mockQuery.mockRejectedValueOnce(Object.assign(new Error("Table x doesn't exist"), { type: "UNKNOWN_TABLE" }));
		expect(await readConfig(src, "SELECT 1", context())).toEqual([]);
		mockQuery.mockRejectedValueOnce(new Error("Authentication failed: password=hunter2"));
		await expect(readConfig(src, "SELECT 1", context())).rejects.toThrow(/^ClickHouse read failed$/);
	});
});

describe("ReadLimiter", () => {
	it("keeps at most `limit` reads in flight, and a waiter that is aborted never starts", async () => {
		const limiter = new ReadLimiter(2);
		const started: number[] = [];
		const controller = new AbortController();
		const runs = [0, 1, 2, 3].map((i) =>
			limiter.run(async () => {
				started.push(i);
				await sleep(10);
				return i;
			}, i === 3 ? controller.signal : undefined)
		);
		controller.abort();
		const results = await Promise.allSettled(runs);
		expect(limiter.peak).toBe(2);
		expect(started).toEqual([0, 1, 2]);
		expect(results[3].status).toBe("rejected");
	});
});

describe("a request's reads are bounded across projects and environments", () => {
	const slowQuery = async () => {
		await sleep(5);
		return { json: async () => [] };
	};

	it("security: never more reads in flight than the limiter allows, however many environments", async () => {
		mockQuery.mockImplementation(slowQuery);
		const grants = ["compliance.dataprotection.view", "ai_security.read", "analyst.read"];
		const limiter = new ReadLimiter(3);
		const out = await getCommandSecurity({
			projects: [project("p-1", 3, grants), project("p-2", 3, grants), project("p-3", 2, grants)],
			window: "24h",
			limiter,
			limits: { parallel: 4, projectTimeoutMs: 5000 },
		});
		expect(out.projects.every((p) => p.status === "ok")).toBe(true);
		// 8 environments × (9 ClickHouse reads — 7 summary, 2 protection — + 1 analyst read), three at a time.
		expect(mockQuery).toHaveBeenCalledTimes(72);
		expect(openFindingsForCommand).toHaveBeenCalledTimes(8);
		expect(limiter.peak).toBe(3);
	});

	it("overview: never more reads in flight than the limiter allows, across Prisma and infrastructure", async () => {
		mockQuery.mockImplementation(slowQuery);
		const limiter = new ReadLimiter(2);
		const out = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", 3, ["alerts.read", "observability.read"]), project("p-2", 2, ["alerts.read", "observability.read"])],
			window: "24h",
			includeOrganisationAlerts: true,
			limiter,
			limits: { parallel: 4, projectTimeoutMs: 5000 },
		});
		expect(out.projects.every((p) => p.status === "ok" && !p.partial)).toBe(true);
		expect(mockQuery).toHaveBeenCalledTimes(15);
		expect(limiter.peak).toBe(2);
	});

	it("overview: a project that times out stops its reads", async () => {
		const signals: AbortSignal[] = [];
		mockQuery.mockImplementation(async (_id: string, args: { abort_signal: AbortSignal }) => {
			signals.push(args.abort_signal);
			await sleep(200);
			return { json: async () => [] };
		});
		const limiter = new ReadLimiter(1);
		const out = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", 4, ["observability.read"])],
			window: "24h",
			includeOrganisationAlerts: false,
			limiter,
			limits: { parallel: 4, projectTimeoutMs: 40 },
		});
		expect(out.projects[0].status).toBe("unavailable");
		await sleep(250);
		// One read had started and was cancelled; the queued ones never ran.
		expect(signals.length).toBe(1);
		expect(signals[0].aborted).toBe(true);
	});
});

describe("organisation-wide alerts", () => {
	it("are read under the same timeout: a stalled read leaves them unavailable and the answer still comes", async () => {
		(firingAlertsByService as jest.Mock).mockImplementation((_org: string, projectId: string | null) =>
			projectId === null ? new Promise(() => undefined) : Promise.resolve({ total: 2, byService: new Map([["api", 2]]), truncated: false })
		);
		const started = Date.now();
		const out = await getCommandOverview({
			organisationId: "org-1",
			projects: [project("p-1", 1, ["alerts.read"])],
			window: "24h",
			includeOrganisationAlerts: true,
			limits: { parallel: 4, projectTimeoutMs: 50 },
		});
		expect(Date.now() - started).toBeLessThan(1000);
		expect(out.totals.organisationAlerts).toBeNull();
		expect(out.totals.firingAlerts).toBe(2);
		expect(out.projects[0].status).toBe("ok");
	});
});
