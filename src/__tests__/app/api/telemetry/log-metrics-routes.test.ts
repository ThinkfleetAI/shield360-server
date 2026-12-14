// SHIELD: log-based metrics routes — reading needs logs.read, changing needs
// alerts.manage and is audited; malformed bodies and ids are answered 400
// before the store; the cron route needs the cron secret.

jest.mock("@/lib/platform/logs/metrics/store", () => ({ listLogMetrics: jest.fn(), createLogMetric: jest.fn(), updateLogMetric: jest.fn(), deleteLogMetric: jest.fn(), getLogMetric: jest.fn() }));
jest.mock("@/lib/platform/logs/metrics/points", () => ({ isLogMetricRange: (v: string) => ["1h", "24h", "7d"].includes(v), readLogMetricPoints: jest.fn().mockResolvedValue([]) }));
jest.mock("@/lib/platform/saved-views/scope", () => ({
	readSavedViewJson: async (r: Request) => {
		try {
			const b = JSON.parse(await r.text());
			return b && typeof b === "object" && !Array.isArray(b) ? b : null;
		} catch {
			return null;
		}
	},
	withSavedViewScope: async (_r: Request, work: (s: unknown) => Promise<unknown>, status = 200) => {
		const data = await work({ userId: "u1", databaseConfigId: "db1" });
		return { status, json: async () => ({ data }) };
	},
}));
jest.mock("@/lib/access/route-access", () => {
	const wrapped: unknown[] = [];
	return { __wrapped: wrapped, withRouteAccess: (access: unknown, handler: unknown) => (wrapped.push(access), handler) };
});
jest.mock("@/lib/audit/route", () => {
	const audited: unknown[] = [];
	return { __audited: audited, withAudit: (handler: unknown) => (audited.push(handler), handler) };
});
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));
jest.mock("@/helpers/server/cron-auth", () => ({ isValidCronJobRequest: () => false }));
jest.mock("@/lib/platform/logs/metrics/live", () => ({ liveLogMetricDeps: {} }));

import * as list from "@/app/api/telemetry/logs/metrics/route";
import * as one from "@/app/api/telemetry/logs/metrics/[id]/route";
import * as points from "@/app/api/telemetry/logs/metrics/[id]/points/route";
import * as cron from "@/app/api/log-metrics/cron/route";
import * as routeAccess from "@/lib/access/route-access";
import * as audit from "@/lib/audit/route";
import * as store from "@/lib/platform/logs/metrics/store";

const mockStore = store as unknown as Record<string, jest.Mock>;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({ status: init?.status ?? 200, json: async () => body }),
};
const req = (body?: string, method = "POST", url = "http://x/api/telemetry/logs/metrics") => new Request(url, { method, body });

it("reads with logs.read and changes with alerts.manage, audited", () => {
	expect((routeAccess as unknown as { __wrapped: unknown[] }).__wrapped).toEqual(["logs.read", "alerts.manage", "alerts.manage", "alerts.manage", "logs.read"]);
	expect((audit as unknown as { __audited: unknown[] }).__audited).toHaveLength(3);
});

it("answers malformed JSON and ids with 400 before the store", async () => {
	expect((await (list.POST as any)(req("{nope"))).status).toBe(400);
	expect((await (one.PATCH as any)(req("[]", "PATCH"), { params: { id: "m1" } })).status).toBe(400);
	expect((await (one.DELETE as any)(req(undefined, "DELETE"), { params: { id: "../x" } })).status).toBe(400);
	expect((await (points.GET as any)(req(undefined, "GET", "http://x/p?range=99d"), { params: { id: "m1" } })).status).toBe(400);
	expect(mockStore.createLogMetric).not.toHaveBeenCalled();
	expect(mockStore.updateLogMetric).not.toHaveBeenCalled();
	expect(mockStore.deleteLogMetric).not.toHaveBeenCalled();
});

it("creates with 201 in the session's environment", async () => {
	mockStore.createLogMetric.mockResolvedValue({ id: "m1" });
	expect((await (list.POST as any)(req(JSON.stringify({ key: "k" })))).status).toBe(201);
	expect(mockStore.createLogMetric.mock.calls[0][0].databaseConfigId).toBe("db1");
});

it("reads points only for a metric of this environment", async () => {
	mockStore.getLogMetric.mockResolvedValue({ id: "m1" });
	const res = await (points.GET as any)(req(undefined, "GET", "http://x/p?range=1h"), { params: { id: "m1" } });
	expect(res.status).toBe(200);
	expect(mockStore.getLogMetric).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "db1" }), "m1");
});

it("refuses the cron route without the cron secret", async () => {
	expect((await cron.POST(req(undefined, "POST", "http://x/api/log-metrics/cron"))).status).toBe(401);
});
