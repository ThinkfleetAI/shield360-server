/** @jest-environment node */

// SHIELD: demo — the read-only demo through the real choke points: withAudit,
// the permission/access wrappers (via lib/licensing/enforcement.ts), and
// withDemoReadOnly on real routes. Reads, including POST queries, still work.

const DEMO_ORG = "demoorg_northwind01";
const DEMO_USER = "demouser_northwind01";

const mockSession = jest.fn();
jest.mock("next-auth/next", () => ({ getServerSession: () => mockSession() }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
const mockMembership = jest.fn();
const mockAuditCreate = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return {
			organisationUser: { findFirst: (...a: unknown[]) => mockMembership(...a) },
			databaseConfig: { findUnique: jest.fn(async () => null) },
			auditEvent: { create: (...a: unknown[]) => mockAuditCreate(...a) },
		};
	},
}));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({
		kind: "user",
		userId: "demouser_northwind01",
		organisationId: "demoorg_northwind01",
		roleKey: "owner",
		permissions: new Set(["*"]),
	})),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "demouser_northwind01", email: "visitor@demo.invalid" })) }));
jest.mock("@/lib/user", () => ({ updateUserProfile: jest.fn(), getUserById: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForUser: jest.fn(async () => ({ id: "cfg-1" })) }));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "demoorg_northwind01" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "p1" })),
}));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "demouser_northwind01", organisationId: "demoorg_northwind01" })),
}));
jest.mock("@/lib/platform/llm/cost", () => ({ getTotalCost: jest.fn(async () => ({ data: [{ total: 12.5 }] })) }));
jest.mock("@/helpers/server/platform", () => ({
	...jest.requireActual("@/helpers/server/platform"),
	validateMetricsRequest: jest.fn(() => ({ success: true })),
}));

import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { withRouteAccess } from "@/lib/access/route-access";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withEntitledPermission, withPermission } from "@/lib/rbac/route";
import { DEMO_READ_ONLY_CODE } from "@/lib/demo/read-only";
import { POST as METRICS_TOTAL_COST } from "@/app/api/metrics/llm/cost/total/route";
import { POST as CHAT_MESSAGE } from "@/app/api/chat/message/route";
import { POST as USER_PROFILE } from "@/app/api/user/profile/route";
import { POST as PROMPT_IMPROVE } from "@/app/api/prompt/improve/route";

const ok = () => jest.fn(async () => Response.json({ ok: true }));
const req = (path: string, method = "POST") =>
	new Request(`http://x${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" ? undefined : "{}",
	});

const saved = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_DEMO_ORGANISATION_ID = DEMO_ORG;
	process.env.SHIELD360_DEMO_USER_ID = DEMO_USER;
	mockSession.mockResolvedValue({ user: { id: DEMO_USER } });
	mockMembership.mockResolvedValue({ organisationId: DEMO_ORG });
});
afterAll(() => {
	process.env = saved;
});

type Wrap = (key: string, handler: jest.Mock) => (request: Request, context?: unknown) => Promise<Response>;
const wrappers: Array<[string, Wrap]> = [
	["withPermission", (key, h) => withPermission(key, h) as any],
	["withEntitledPermission", (key, h) => withEntitledPermission("feature", key, h) as any],
	["withCurrentOrganisationPermission", (key, h) => withCurrentOrganisationPermission(key, h) as any],
	["withRouteAccess", (key, h) => withRouteAccess(key, h) as any],
	["withAudit", (_key, h) => withAudit(h) as any],
];

describe.each(wrappers)("%s in the demo organization", (_name, wrap) => {
	it.each(["organisation.manage", "vault:write", "collector.policy", "budgets.manage"])("refuses a change guarded by %s", async (key) => {
		const handler = ok();
		const res = await wrap(key, handler)(req("/api/some/settings", "PUT"), {});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ err: getMessage().DEMO_READ_ONLY_REFUSED, code: DEMO_READ_ONLY_CODE });
		expect(handler).not.toHaveBeenCalled();
	});

	it("lets GET through", async () => {
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/some/settings", "GET"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("runs the handler for a customer organization", async () => {
		mockSession.mockResolvedValue({ user: { id: "customer-user-1" } });
		mockMembership.mockResolvedValue({ organisationId: "customer-org-1" });
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/some/settings", "PUT"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});
});

describe("POST queries guarded by a read key", () => {
	it.each(["metrics.read", "traces.read", "compliance.dataprotection.view"])("pass through %s", async (key) => {
		const handler = ok();
		expect((await (withPermission(key, handler) as any)(req("/api/some/query"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("a real metrics route answers the demo user", async () => {
		const res = await (METRICS_TOTAL_COST as any)(req("/api/metrics/llm/cost/total"), {});
		expect(res.status).toBe(200);
	});
});

describe("routes outside the shared choke points", () => {
	it("refuses Rex in the demo, saying AI is off", async () => {
		const res = await (CHAT_MESSAGE as any)(req("/api/chat/message"), {});
		expect(res.status).toBe(403);
		expect((await res.json()).err).toBe(getMessage().DEMO_AI_DISABLED);
	});

	it("refuses prompt improvement (a paid model call)", async () => {
		const res = await (PROMPT_IMPROVE as any)(req("/api/prompt/improve"), {});
		expect(res.status).toBe(403);
	});

	it("refuses editing the shared demo user's profile", async () => {
		const res = await (USER_PROFILE as any)(req("/api/user/profile"), {});
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe(DEMO_READ_ONLY_CODE);
	});
});

describe("the audit log", () => {
	it("records nothing a demo visitor does (it would show visitors to each other)", async () => {
		await writeAuditEvent({ category: "auth", action: "auth.sign-in", outcome: "success" }, { actorType: "user", actorId: DEMO_USER });
		await writeAuditEvent({ category: "change", action: "x.update", outcome: "denied" }, { actorType: "user", organisationId: DEMO_ORG });
		expect(mockAuditCreate).not.toHaveBeenCalled();
		await writeAuditEvent({ category: "change", action: "x.update", outcome: "success" }, { actorType: "user", actorId: "u1", organisationId: "customer-org-1" });
		expect(mockAuditCreate).toHaveBeenCalledTimes(1);
	});
});
