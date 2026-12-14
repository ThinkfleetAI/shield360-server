// SHIELD: log triage and query actions — the routes refuse malformed input
// with 400 before any read or write, keep their access checks, and a new
// dashboard needs dashboard.create on top of dashboard.update.
const mockTriage = jest.fn();
const mockGroups = jest.fn();
const mockAddPanel = jest.fn();
const mockRequire = jest.fn();
const mockPrincipal = jest.fn();

jest.mock("@/lib/platform/triage/read", () => ({
	readTriage: (...args: unknown[]) => mockTriage(...args),
	readLogGroups: (...args: unknown[]) => mockGroups(...args),
}));
jest.mock("@/lib/platform/query-actions/dashboard-panel-server", () => ({ addQueryPanel: (...args: unknown[]) => mockAddPanel(...args) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: () => mockPrincipal(),
	allows: (grants: string[], key: string) => grants.includes(key),
}));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: Record<string, unknown[]> = {};
	return {
		__wrapped: wrapped,
		requireRouteAccess: (...args: unknown[]) => mockRequire(...args),
		withRouteAccess: (access: unknown, handler: unknown, options: unknown) => {
			wrapped[String((handler as { name?: string }).name || access)] = [access, options];
			(handler as { __access?: unknown }).__access = [access, options];
			return handler;
		},
	};
});
jest.mock("@/constants/shield360-context", () => ({ getRequestEnvironment: () => "production" }));

import { POST as triagePost } from "@/app/api/telemetry/triage/route";
import { POST as groupsPost } from "@/app/api/telemetry/logs/groups/route";
import { GET as accessGet } from "@/app/api/telemetry/query-actions/route";
import { POST as panelPost } from "@/app/api/telemetry/query-actions/dashboard-panel/route";
import * as en from "@/constants/messages/en";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};

type Handler = (req: Request) => Promise<{ status: number; json: () => Promise<any> }>;
const timeLimit = { start: "2026-11-08T00:00:00.000Z", end: "2026-11-09T00:00:00.000Z", type: "CUSTOM" };
const list = { timeLimit, selectedConfig: { filterClauses: [{ scope: "field", key: "service", op: "is", values: ["checkout"] }] } };

function request(body: unknown) {
	return {
		url: "http://localhost/api/x",
		headers: new Headers(),
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		},
	} as unknown as Request;
}
const call = (handler: unknown, body: unknown) => (handler as Handler)(request(body));
const accessOf = (handler: unknown) => (handler as { __access?: unknown[] }).__access;

beforeEach(() => {
	mockTriage.mockReset().mockResolvedValue({ err: null, rows: [] });
	mockGroups.mockReset().mockResolvedValue({ err: null, groups: [] });
	mockAddPanel.mockReset().mockResolvedValue({ status: 200, data: { boardId: "b", boardTitle: "B", widgetId: "w" } });
	mockRequire.mockReset().mockResolvedValue(null);
	mockPrincipal.mockReset();
});

describe("POST /api/telemetry/triage", () => {
	it("is an observability read that needs a database config", () => {
		expect(accessOf(triagePost)).toEqual(["observability.read", { requireDbConfig: true }]);
	});

	it.each([
		["malformed JSON", new Error("bad json"), en.TELEMETRY_SOURCE_INVALID_JSON],
		["an array body", [], en.LOG_MODES_INVALID],
		["no signal", { ...list }, en.LOG_MODES_INVALID],
		["metrics", { ...list, signal: "metrics" }, en.LOG_MODES_INVALID],
		["a bad target kind", { ...list, signal: "logs", target: { kind: "everything" } }, en.LOG_TRIAGE_INVALID_TARGET],
		["a malformed target clause", { ...list, signal: "logs", target: { kind: "clause", clause: { scope: "attribute", key: "a b", op: "is", values: ["x"] } } }, en.LOG_TRIAGE_INVALID_TARGET],
		["a clause the signal lacks", { ...list, signal: "traces", target: { kind: "clause", clause: { scope: "field", key: "severity", op: "is", values: ["error"] } } }, en.LOG_TRIAGE_INVALID_TARGET],
		["a missing range", { selectedConfig: {}, signal: "logs" }, null],
	])("refuses %s with 400 before any read", async (_name, body, err) => {
		const res = await call(triagePost, body);
		expect(res.status).toBe(400);
		if (err) expect((await res.json()).err).toBe(err);
		expect(mockTriage).not.toHaveBeenCalled();
	});

	it("refuses malformed filter clauses with 400", async () => {
		const res = await call(triagePost, { timeLimit, selectedConfig: { filterClauses: [{ scope: "field", key: "nope", op: "is", values: ["x"] }] }, signal: "logs" });
		expect(res.status).toBe(400);
		expect(mockTriage).not.toHaveBeenCalled();
	});

	it("reads with the checked target; errors by default", async () => {
		await call(triagePost, { ...list, signal: "logs" });
		expect(mockTriage).toHaveBeenCalledWith("logs", expect.objectContaining({ timeLimit, environment: "production" }), { kind: "errors" });
		const clause = { scope: "attribute", key: "http.route", op: "is", values: ["/pay", "/pay"] };
		await call(triagePost, { ...list, signal: "traces", target: { kind: "clause", clause } });
		expect(mockTriage).toHaveBeenLastCalledWith("traces", expect.anything(), { kind: "clause", clause: { ...clause, values: ["/pay"] } });
	});
});

describe("POST /api/telemetry/logs/groups", () => {
	it("is an observability read", () => {
		expect(accessOf(groupsPost)).toEqual(["observability.read", { requireDbConfig: true }]);
	});

	it.each([
		["no field", { ...list }],
		["the body", { ...list, field: { scope: "field", key: "body" } }],
		["a span field", { ...list, field: { scope: "field", key: "span_name" } }],
		["a malformed key", { ...list, field: { scope: "attribute", key: "x'); DROP" } }],
	])("refuses %s with 400", async (_name, body) => {
		const res = await call(groupsPost, body);
		expect(res.status).toBe(400);
		expect(mockGroups).not.toHaveBeenCalled();
	});

	it("groups by a fixed field or an attribute", async () => {
		await call(groupsPost, { ...list, field: { scope: "resource", key: "host.name" } });
		expect(mockGroups).toHaveBeenCalledWith("logs", expect.anything(), { scope: "resource", key: "host.name" });
	});
});

describe("GET /api/telemetry/query-actions", () => {
	it("says which actions the caller's role allows", async () => {
		expect(accessOf(accessGet)?.[0]).toBe("observability.read");
		mockPrincipal.mockResolvedValue({ permissions: ["alerts.manage", "dashboard.update"] });
		const res = await (accessGet as unknown as Handler)(request(null));
		expect(await res.json()).toEqual({ createAlertRule: true, createDashboard: false, updateDashboard: true });
		mockPrincipal.mockResolvedValue({ permissions: [] });
		expect(await (await (accessGet as unknown as Handler)(request(null))).json()).toEqual({ createAlertRule: false, createDashboard: false, updateDashboard: false });
	});
});

describe("POST /api/telemetry/query-actions/dashboard-panel", () => {
	const good = { signal: "logs", clauses: list.selectedConfig.filterClauses, title: "Checkout logs", board: { kind: "existing", id: "0b9a4d6c-4c1e-4c4a-9d8e-0f3a1c2b3d4e" } };

	it("needs dashboard.update and a database config", () => {
		expect(accessOf(panelPost)).toEqual(["dashboard.update", { requireDbConfig: true }]);
	});

	it.each([
		["malformed JSON", new Error("bad")],
		["raw SQL in place of clauses", { ...good, clauses: "SELECT 1" }],
		["a query text field", { ...good, clauses: [{ scope: "field", key: "service", op: "raw", values: ["1=1"] }] }],
		["a bad board id", { ...good, board: { kind: "existing", id: "1 OR 1=1" } }],
		["no title", { ...good, title: "  " }],
		["a metrics query", { ...good, signal: "metrics" }],
	])("refuses %s with 400 before saving", async (_name, body) => {
		const res = await call(panelPost, body);
		expect(res.status).toBe(400);
		expect(mockAddPanel).not.toHaveBeenCalled();
	});

	it("adds to an existing board without asking for dashboard.create", async () => {
		const res = await call(panelPost, good);
		expect(res.status).toBe(200);
		expect(mockRequire).not.toHaveBeenCalled();
		expect(mockAddPanel).toHaveBeenCalledWith(expect.objectContaining({ signal: "logs", title: "Checkout logs" }), en.QUERY_ACTION_PANEL_DESCRIPTION);
	});

	it("needs dashboard.create for a new board", async () => {
		mockRequire.mockResolvedValueOnce({ status: 403, json: async () => ({ err: "no" }) });
		const res = await call(panelPost, { ...good, board: { kind: "new", title: "Triage" } });
		expect(mockRequire).toHaveBeenCalledWith("dashboard.create", expect.anything());
		expect(res.status).toBe(403);
		expect(mockAddPanel).not.toHaveBeenCalled();
	});
});
