/** @jest-environment node */
const mockSession = jest.fn();
jest.mock("next-auth/next", () => ({ getServerSession: () => mockSession() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
const mockMembership = jest.fn();
const mockConfig = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return {
			organisationUser: { findFirst: (...a: unknown[]) => mockMembership(...a) },
			databaseConfig: { findUnique: (...a: unknown[]) => mockConfig(...a) },
		};
	},
}));

// SHIELD: "demo-key" is a live key bound to "cfg_demo_0001".
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "demo-key" ? [null, { id: "k1", databaseConfigId: "cfg_demo_0001" }] : [null, null]
	),
}));

import getMessage from "@/constants/messages";
import {
	DEMO_READ_ONLY_CODE,
	allowedInDemo,
	isDemoSession,
	refuseDemoChange,
	withDemoReadOnly,
} from "@/lib/demo/read-only";

const DEMO_ORG = "demoorg_northwind01";
const DEMO_USER = "demouser_northwind01";
const saved = { ...process.env };

const req = (path: string, method = "POST", headers: Record<string, string> = {}) =>
	new Request(`http://x${path}`, { method, headers });

beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = DEMO_ORG;
	process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	mockSession.mockResolvedValue({ user: { id: "someone-else-1" } });
	mockMembership.mockResolvedValue({ organisationId: "customer-org-1" });
});
afterAll(() => {
	process.env = saved;
});

describe("the demo organization is read-only", () => {
	it("refuses every change by the shared demo user, without asking the database", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
			const refused = await refuseDemoChange(req("/api/collector/policy", method));
			expect(refused?.status).toBe(403);
			expect(await refused!.json()).toEqual({ err: getMessage().DEMO_READ_ONLY_REFUSED, code: DEMO_READ_ONLY_CODE });
		}
		expect(mockMembership).not.toHaveBeenCalled();
	});

	it("refuses the demo user even when the database is down (fails closed for the demo)", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		mockMembership.mockRejectedValue(new Error("down"));
		expect((await refuseDemoChange(req("/api/budgets", "POST")))?.status).toBe(403);
	});

	it("refuses anybody whose current organization is the demo", async () => {
		mockMembership.mockResolvedValue({ organisationId: DEMO_ORG });
		expect((await refuseDemoChange(req("/api/governance/risks", "PATCH")))?.status).toBe(403);
	});

	it("leaves every other organization alone, and fails open for them on a lookup fault", async () => {
		expect(await refuseDemoChange(req("/api/governance/risks", "PATCH"))).toBeNull();
		mockMembership.mockRejectedValue(new Error("down"));
		expect(await refuseDemoChange(req("/api/governance/risks", "PATCH"))).toBeNull();
	});

	it("follows an API key to its config's organization", async () => {
		mockConfig.mockResolvedValue({ project: { organisationId: DEMO_ORG } });
		const refused = await refuseDemoChange(
			req("/api/prompt", "POST", { authorization: "Bearer demo-key", "x-database-config-id": "cfg_demo_0001" })
		);
		expect(refused?.status).toBe(403);
		expect(mockSession).not.toHaveBeenCalled();
	});

	// SHIELD: the demo user cannot escape read-only by naming a customer's
	// config in a forged binding header.
	it("ignores a binding header no live key backs", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		mockConfig.mockResolvedValue({ project: { organisationId: "customer-org-1" } });
		const refused = await refuseDemoChange(req("/api/prompt", "POST", { "x-database-config-id": "cfg_customer" }));
		expect(refused?.status).toBe(403);
		expect(mockConfig).not.toHaveBeenCalled();
	});

	it("lets reads, sign-in and organization switching through", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		expect(await refuseDemoChange(req("/api/budgets", "GET"))).toBeNull();
		expect(await refuseDemoChange(req("/api/auth/callback/demo", "POST"))).toBeNull();
		expect(await refuseDemoChange(req("/api/organisation/current/abc", "POST"))).toBeNull();
		expect(allowedInDemo("/api/authority")).toBe(false);
	});

	it("allows exactly POST /api/organisation/current/<id>, not other methods or nested paths", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		for (const [path, method] of [
			["/api/organisation/current", "PUT"],
			["/api/organisation/current", "DELETE"],
			["/api/organisation/current", "POST"],
			["/api/organisation/current/abc", "PUT"],
			["/api/organisation/current/abc", "DELETE"],
			["/api/organisation/current/abc", "PATCH"],
			["/api/organisation/current/invite", "PUT"],
			["/api/organisation/current/abc/invite", "POST"],
			["/api/organisation/current/projects/current/p1", "POST"],
			["/api/organisation/currently/abc", "POST"],
		]) {
			expect([path, method, (await refuseDemoChange(req(path, method)))?.status]).toEqual([path, method, 403]);
		}
		expect(allowedInDemo("/api/organisation/current/abc", "post")).toBe(true);
		expect(allowedInDemo("/api/organisation/current/abc", "PUT")).toBe(false);
		expect(allowedInDemo("/api/auth/signout", "DELETE")).toBe(true);
	});

	it("logs a refusal to the server log, without the request's contents", async () => {
		const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		await refuseDemoChange(new Request("http://x/api/budgets", { method: "POST", body: JSON.stringify({ secret: "s3cr3t-value" }) }));
		const lines = log.mock.calls.map((call) => String(call[0]));
		log.mockRestore();
		expect(lines.some((line) => line.includes("Demo refused") && line.includes("POST /api/budgets"))).toBe(true);
		expect(lines.join("\n")).not.toContain("s3cr3t-value");
	});

	it("is inert when the demo is not configured, and asks nothing", async () => {
		delete process.env.SHIELD360_DEMO_USER_ID;
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		expect(await refuseDemoChange(req("/api/budgets", "POST"))).toBeNull();
		expect(mockSession).not.toHaveBeenCalled();
		expect(await isDemoSession()).toBe(false);
	});

	it("is inert outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		expect(await refuseDemoChange(req("/api/budgets", "POST"))).toBeNull();
	});

	it("tells the banner who is in the demo", async () => {
		expect(await isDemoSession()).toBe(false);
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		expect(await isDemoSession()).toBe(true);
	});
});

describe("withDemoReadOnly", () => {
	const handler = jest.fn(async () => Response.json({ ok: true }));

	it("refuses a change in the demo and never runs the handler", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		const res = await (withDemoReadOnly(handler) as any)(req("/api/user/profile"), {});
		expect(res.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});

	it("says the AI features are off on an AI route", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		const res = await (withDemoReadOnly(handler, { ai: true }) as any)(req("/api/chat/message"), {});
		expect(res.status).toBe(403);
		expect((await res.json()).err).toBe(getMessage().DEMO_AI_DISABLED);
	});

	it("refuses reads too for a handler that changes something (allMethods)", async () => {
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		const res = await (withDemoReadOnly(handler, { allMethods: true }) as any)(req("/api/alerting/slack/install", "GET"), {});
		expect(res.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
		mockSession.mockResolvedValue({ user: { id: "someone-else-1" } });
		expect((await (withDemoReadOnly(handler, { allMethods: true }) as any)(req("/api/alerting/slack/install", "GET"), {})).status).toBe(200);
	});

	it("runs the handler for everybody else, and for reads", async () => {
		expect((await (withDemoReadOnly(handler) as any)(req("/api/user/profile"), {})).status).toBe(200);
		mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
		expect((await (withDemoReadOnly(handler) as any)(req("/api/user/profile", "GET"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalledTimes(2);
	});
});
