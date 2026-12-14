/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
	requireRouteAccess: jest.fn(),
}));
jest.mock("@/lib/platform/ai-code/run", () => ({ repoConnectorsFor: jest.fn() }));
jest.mock("@/lib/platform/connectors/pull/crud", () => ({ requireCurrentProject: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({
	resolveCollectorTenant: jest.fn(),
}));
jest.mock("@/lib/platform/cost-of-code/queries", () => ({
	costOfCode: jest.fn(),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => {
	const consume = jest.fn();
	return { getLimiter: () => ({ consume }), __consume: consume };
});
// parseWindow sits beside the collector reads, which reach the session stack.
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), connectorDataCollector: jest.fn() }));

import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { repoConnectorsFor } from "@/lib/platform/ai-code/run";
import { requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { POST } from "@/app/api/costs/code/route";
import * as en from "@/constants/messages/en";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { costOfCode } from "@/lib/platform/cost-of-code/queries";
import { getCurrentUser } from "@/lib/session";
const consume = (require("@/lib/ratelimit/limiter") as { __consume: jest.Mock }).__consume;

const resolveTenant = resolveCollectorTenant as jest.Mock;
const report = costOfCode as jest.Mock;
const access = requireRouteAccess as jest.Mock;
const repos = repoConnectorsFor as jest.Mock;
const project = requireCurrentProject as jest.Mock;

function request(body?: string): Request {
	return new Request("http://localhost/api/costs/code", { method: "POST", ...(body === undefined ? {} : { body }) });
}

beforeEach(() => {
	consume.mockReset();
	consume.mockResolvedValue({ allowed: true, remaining: 29, resetMs: 60_000 });
	(getCurrentUser as jest.Mock).mockReset();
	(getCurrentUser as jest.Mock).mockResolvedValue({ id: "user-7" });
	report.mockReset();
	resolveTenant.mockReset();
	resolveTenant.mockResolvedValue([null, "db-1"]);
	report.mockResolvedValue({ paths: [] });
	access.mockReset();
	access.mockResolvedValue(null);
	project.mockReset();
	project.mockResolvedValue({ organisationId: "org-1", projectId: "proj-1" });
	repos.mockReset();
	repos.mockResolvedValue([
		{ settings: JSON.stringify({ target: "https://github.com/Acme/Shop.git" }) },
		{ settings: JSON.stringify({ target: "not a repo" }) },
	]);
});

describe("POST /api/costs/code", () => {
	it("is wrapped in route access with a neutral key and a required database config", () => {
		expect(withRouteAccess).toHaveBeenCalledWith("costs.read", expect.any(Function), { requireDbConfig: true });
	});

	it("reads the caller's own tenant, for the requested window and service", async () => {
		const res = await POST(request(JSON.stringify({ timeLimit: { start: "2026-10-01T00:00:00Z", end: "2026-10-08T00:00:00Z" }, service: " shop-api " })));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: { paths: [] } });
		const [tenant, window, options] = report.mock.calls[0];
		expect(tenant).toBe("db-1");
		expect(window.start.toISOString()).toBe("2026-10-01T00:00:00.000Z");
		expect(options).toEqual({ service: "shop-api", repoKeys: ["github.com/acme/shop"], canReadAiCode: true, signal: expect.any(AbortSignal) });
		expect(repos).toHaveBeenCalledWith("proj-1", "production");
	});

	it("limits reports per person and answers 429 with Retry-After", async () => {
		consume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 12_300 });
		// The global Response in this suite may not keep headers; read what the route passed.
		const retryAfter = jest.spyOn(Response, "json");
		const res = await POST(request());
		expect(res.status).toBe(429);
		expect(retryAfter.mock.calls.at(-1)?.[1]).toEqual({ status: 429, headers: { "Retry-After": "13" } });
		expect(report).not.toHaveBeenCalled();
		expect(consume).toHaveBeenCalledWith("cost-of-code/user-user-7", 30, 60_000);
		retryAfter.mockRestore();
	});

	it("reads the per-minute limit from the environment, and keys a session-less caller by its database config", async () => {
		const saved = process.env.SHIELD360_COST_OF_CODE_RUNS_PER_MINUTE;
		process.env.SHIELD360_COST_OF_CODE_RUNS_PER_MINUTE = "5";
		(getCurrentUser as jest.Mock).mockResolvedValue(null);
		try {
			await POST(request());
			expect(consume).toHaveBeenCalledWith("cost-of-code/config-db-1", 5, 60_000);
		} finally {
			if (saved === undefined) delete process.env.SHIELD360_COST_OF_CODE_RUNS_PER_MINUTE;
			else process.env.SHIELD360_COST_OF_CODE_RUNS_PER_MINUTE = saved;
		}
	});

	it("ignores any tenant named in the body", async () => {
		await POST(request(JSON.stringify({ databaseConfigId: "someone-else", tenantId: "x" })));
		expect(report.mock.calls[0][0]).toBe("db-1");
	});

	it("defaults the window when the body is empty", async () => {
		expect((await POST(request())).status).toBe(200);
		expect(report).toHaveBeenCalledWith("db-1", expect.objectContaining({ start: expect.any(Date), end: expect.any(Date) }), { service: "", repoKeys: ["github.com/acme/shop"], canReadAiCode: true, signal: expect.any(AbortSignal) });
	});

	it("leaves AI-code data out for a role without ai_code.read", async () => {
		access.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await POST(request("{}"))).status).toBe(200);
		expect(access).toHaveBeenCalledWith("ai_code.read", expect.any(Request));
		expect(report.mock.calls[0][2]).toEqual({ service: "", repoKeys: [], canReadAiCode: false, signal: expect.any(AbortSignal) });
		expect(repos).not.toHaveBeenCalled();
	});

	it("joins no repositories when there is no current project", async () => {
		project.mockRejectedValue(new Error("Choose a project first."));
		await POST(request("{}"));
		expect(report.mock.calls[0][2]).toEqual({ service: "", repoKeys: [], canReadAiCode: true, signal: expect.any(AbortSignal) });
	});

	it("refuses malformed JSON and non-object bodies with 400", async () => {
		for (const body of ["{not json", "[1,2]", "\"text\"", "null"]) {
			const res = await POST(request(body));
			expect(res.status).toBe(400);
		}
		expect(report).not.toHaveBeenCalled();
	});

	it("refuses a service that is not a short string", async () => {
		for (const service of [42, ["a"], "x".repeat(300)]) {
			expect((await POST(request(JSON.stringify({ service })))).status).toBe(400);
		}
		expect(report).not.toHaveBeenCalled();
	});

	it("refuses a window that ends before it starts", async () => {
		const res = await POST(request(JSON.stringify({ timeLimit: { start: "2026-10-08T00:00:00Z", end: "2026-10-01T00:00:00Z" } })));
		expect(res.status).toBe(400);
	});

	it("refuses an unauthenticated caller, and one with no database, before reading anything", async () => {
		resolveTenant.mockResolvedValue(["Unauthorized", null]);
		expect((await POST(request("{}"))).status).toBe(401);
		resolveTenant.mockResolvedValue(["No database config present!", null]);
		expect((await POST(request("{}"))).status).toBe(403);
		expect(report).not.toHaveBeenCalled();
	});

	it("reads a missing table as unavailable, and hides other failures behind a generic message", async () => {
		report.mockRejectedValueOnce(new Error("UNKNOWN_TABLE otel_traces"));
		expect(await (await POST(request("{}"))).json()).toEqual({ data: [], unavailable: true });
		report.mockRejectedValueOnce(new Error("Code: 47 secret-ish detail"));
		const res = await POST(request("{}"));
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret-ish");
	});

	it("says a range too big for one report is too big, with 422, without the database's detail", async () => {
		report.mockRejectedValueOnce(new Error("Limit for rows (controlled by 'max_rows_to_read' setting) exceeded, secret-ish"));
		const res = await POST(request("{}"));
		expect(res.status).toBe(422);
		const body = await res.json();
		expect(body).toEqual({ err: en.COST_OF_CODE_TOO_MUCH_DATA });
		expect(JSON.stringify(body)).not.toContain("secret-ish");
	});
});
