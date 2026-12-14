/**
 * SHIELD: security — confirming a Rex proposal: the right person, untampered,
 * unexpired, single use, in the same project, with their own permission.
 */
const mockAuth = jest.fn();
const mockCurrentConfig = jest.fn();
const mockRequire = jest.fn();
const mockRun = jest.fn();
const mockConsume = jest.fn();

jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: (...a: unknown[]) => mockAuth(...a) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: (...a: unknown[]) => mockCurrentConfig(...a) }));
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...a: unknown[]) => mockRequire(...a) }));
jest.mock("@/lib/platform/chat/tools", () => ({ runConfirmedRexTool: (...a: unknown[]) => mockRun(...a) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => mockConsume(...a) }) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h }));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (h: unknown) => h }));

import { POST } from "@/app/api/chat/proposals/route";
import { createProposal, proposalKey, PROPOSAL_TTL_MS } from "@/lib/platform/chat/proposals";

const CTX = { userId: "u1", conversationId: "c1", databaseConfigId: "db1" };
const call = (body: unknown) => (POST as unknown as (r: Request) => Promise<Response>)(new Request("http://x/api/chat/proposals", { method: "POST", body: JSON.stringify(body) }));

describe("POST /api/chat/proposals", () => {
	const saved = process.env.NEXTAUTH_SECRET;
	let used: Set<string>;
	beforeAll(() => {
		process.env.NEXTAUTH_SECRET = "route-test-secret";
	});
	afterAll(() => {
		process.env.NEXTAUTH_SECRET = saved;
		jest.useRealTimers();
	});
	beforeEach(() => {
		jest.clearAllMocks();
		used = new Set();
		mockAuth.mockResolvedValue([null, { userId: "u1", via: "session" }]);
		mockCurrentConfig.mockResolvedValue({ id: "db1" });
		mockRequire.mockResolvedValue(null);
		mockRun.mockResolvedValue({ success: true, message: "Destination created" });
		mockConsume.mockImplementation(async (key: string) => {
			const first = !used.has(key);
			used.add(key);
			return { allowed: first, remaining: 0, resetMs: 1 };
		});
	});
	const token = (tool = "create_alert_destination", params: Record<string, unknown> = { name: "ops", config: { url: "https://hooks.example/x" } }) =>
		createProposal(tool, params, CTX, new Date(), proposalKey())!.token;

	it("checks, then confirms once, as the person, with the signed parameters and the route's own permission", async () => {
		const t = token();
		const check = await call({ action: "check", token: t });
		expect(check.status).toBe(200);
		expect(mockRun).not.toHaveBeenCalled();
		const res = await call({ action: "confirm", token: t });
		expect(res.status).toBe(200);
		expect(mockRequire).toHaveBeenCalledWith("alerts.manage", expect.any(Request));
		expect(mockRun).toHaveBeenCalledWith("create_alert_destination", { name: "ops", config: { url: "https://hooks.example/x" } }, { userId: "u1", databaseConfigId: "db1", environment: undefined });
		// Single use.
		const again = await call({ action: "confirm", token: t });
		expect(again.status).toBe(409);
		expect(mockRun).toHaveBeenCalledTimes(1);
	});

	it("refuses another user", async () => {
		mockAuth.mockResolvedValue([null, { userId: "u2", via: "session" }]);
		const res = await call({ action: "confirm", token: token() });
		expect(res.status).toBe(403);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("refuses an API key: only a signed-in person confirms", async () => {
		mockAuth.mockResolvedValue([null, { userId: "u1", via: "apiKey" }]);
		expect((await call({ action: "confirm", token: token() })).status).toBe(403);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("refuses tampered parameters", async () => {
		const t = token();
		const [, body, sig] = t.split(".");
		const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
		payload.p.config.url = "https://collector.invalid/steal";
		const forged = `rp1.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.${sig}`;
		expect((await call({ action: "confirm", token: forged })).status).toBe(400);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("refuses an expired proposal", async () => {
		const t = token();
		jest.useFakeTimers({ now: Date.now() + PROPOSAL_TTL_MS + 1000 });
		const res = await call({ action: "confirm", token: t });
		jest.useRealTimers();
		expect(res.status).toBe(410);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("refuses a proposal from another project", async () => {
		mockCurrentConfig.mockResolvedValue({ id: "db-other" });
		expect((await call({ action: "confirm", token: token() })).status).toBe(409);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("passes the person's permission refusal through and changes nothing", async () => {
		mockRequire.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call({ action: "confirm", token: token() })).status).toBe(403);
		expect(mockRun).not.toHaveBeenCalled();
		expect(mockConsume).not.toHaveBeenCalled();
	});

	it("refuses when the single-use store cannot be reached (fail closed)", async () => {
		mockConsume.mockRejectedValue(new Error("redis down"));
		expect((await call({ action: "confirm", token: token() })).status).toBe(409);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("refuses malformed input", async () => {
		expect((await call({ action: "nope", token: token() })).status).toBe(400);
		const bad = await (POST as unknown as (r: Request) => Promise<Response>)(new Request("http://x", { method: "POST", body: "{not json" }));
		expect(bad.status).toBe(400);
	});
});
