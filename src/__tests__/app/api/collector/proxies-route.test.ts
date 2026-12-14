/**
 * @jest-environment node
 */
// SHIELD: GET /api/collector/proxies — collector.read, the current
// environment's proxies only, read-only.
import { readFileSync } from "fs";
import { join } from "path";

const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/proxies", () => ({ listProxies: jest.fn() }));
jest.mock("@/lib/platform/extension/base-url", () => ({ extensionBaseUrl: jest.fn(() => "https://s360.example.com") }));

class TestResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

import { GET } from "@/app/api/collector/proxies/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { listProxies } from "@/lib/platform/collector/proxies";

const request = () => ({ headers: new Headers(), url: "https://s360.example.com/api/collector/proxies" }) as unknown as Request;

describe("GET /api/collector/proxies", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		requireRouteAccess.mockResolvedValue(null);
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "db_current" }]);
		(listProxies as jest.Mock).mockResolvedValue({ proxies: [{ id: "p1" }], heartbeatsUnavailable: false });
	});

	it("needs collector.read", async () => {
		requireRouteAccess.mockResolvedValue(TestResponse.json({ err: "Forbidden" }, { status: 403 }));
		const res = (await (GET as unknown as (r: Request, c: unknown) => Promise<unknown>)(request(), {})) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenCalledWith("collector.read", expect.anything());
		expect(listProxies).not.toHaveBeenCalled();
	});

	it("lists the current environment's proxies with the setup base URL", async () => {
		const res = (await (GET as unknown as (r: Request, c: unknown) => Promise<unknown>)(request(), {})) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ baseUrl: "https://s360.example.com", proxies: [{ id: "p1" }], heartbeatsUnavailable: false, hostedProxy: null });
		expect(listProxies).toHaveBeenCalledWith("db_current");
	});

	it("refuses without a resolvable environment", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([TestResponse.json({ err: "x" }, { status: 404 }), null]);
		const res = (await (GET as unknown as (r: Request, c: unknown) => Promise<unknown>)(request(), {})) as unknown as TestResponse;
		expect(res.status).toBe(404);
		expect(listProxies).not.toHaveBeenCalled();
	});

	it("is read-only, uses a neutral access key and reuses the device revoke route", () => {
		const api = join(__dirname, "../../../../app/api/collector");
		const source = readFileSync(join(api, "proxies/route.ts"), "utf8");
		expect(source).not.toMatch(/export const (POST|PUT|PATCH|DELETE)\b/);
		expect(source).not.toMatch(/"[a-z_]+:[a-z_]+"/);
		expect(source).toMatch(/withCurrentOrganisationPermission\("collector\.read"/);
		// Revoking a proxy is the existing device route, audited and permission-checked.
		const revoke = readFileSync(join(api, "devices/[id]/route.ts"), "utf8");
		expect(revoke).toMatch(/withAudit\(/);
	});
});
