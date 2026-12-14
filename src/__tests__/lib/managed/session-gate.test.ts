/**
 * @jest-environment node
 *
 * SHIELD: managed services — getCurrentUser is where routes that check no
 * permission meet the provider rules: a provider's staff member is nobody to
 * a change, an export or a page about people, and a POST query only passes
 * when its route declared one of their reads. Everybody else is unchanged.
 */
const mockHeaderValues = new Map<string, string>();
// One object per request, as Next.js keeps it: the declaration and the guard
// read the same one, and the next request starts with a new one.
const mockRequest: { headers: { get: (name: string) => string | null } } = { headers: { get: () => null } };
jest.mock("next/headers", () => ({ headers: () => mockRequest.headers }));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn(async () => ({ user: { id: "user_1" } })) }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/user", () => ({ getUserById: jest.fn(async ({ id }: { id: string }) => ({ id, email: "ana@shield360.ai" })) }));
const mockMembership: { value: Record<string, unknown> | null } = { value: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationUser: {
			findFirst: jest.fn(async ({ where }: { where: { role?: string } }) =>
				mockMembership.value && (!where.role || mockMembership.value.role === where.role) ? mockMembership.value : null
			),
			updateMany: jest.fn(async () => ({ count: 0 })),
		},
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { getCurrentUser } from "@/lib/session";
import { declareRouteAccess } from "@/lib/managed/request";

/** A new request: its own header object, so nothing declared or looked up by the last one is seen. */
const on = (path: string, method = "GET") => {
	mockHeaderValues.clear();
	mockHeaderValues.set("x-shield360-request-path", path);
	mockHeaderValues.set("x-shield360-request-method", method);
	mockRequest.headers = { get: (name: string) => mockHeaderValues.get(name.toLowerCase()) ?? null };
};

const provider = (expiresInDays: number, revoked = false) => ({
	id: "ou_1",
	organisationId: "org_a",
	userId: "user_1",
	role: "provider",
	accessLastRecordedAt: new Date(),
	providerGrant: {
		id: "grant_1",
		organisationId: "org_a",
		providerKey: "shield360",
		expiresAt: new Date(Date.now() + expiresInDays * 86_400_000),
		revokedAt: revoked ? new Date() : null,
	},
});

describe("getCurrentUser for a provider's staff member", () => {
	it("is themself for reads, and nobody for changes, exports and people", async () => {
		mockMembership.value = provider(30);
		on("/api/alerting/events");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
		for (const [path, method] of [
			["/api/alerting/rules", "POST"],
			["/api/alerting/events/a1/acknowledge", "POST"],
			["/api/budgets/b1", "PATCH"],
			["/api/visibility/spend-report/export", "POST"],
			["/api/organisation/org_a/members", "GET"],
			["/api/visibility/roster", "GET"],
		]) {
			on(path, method);
			expect(await getCurrentUser()).toBeNull();
		}
	});

	it("lets a POST query through only when its route declared a read they hold", async () => {
		mockMembership.value = provider(30);
		on("/api/visibility/spend", "POST");
		expect(await getCurrentUser()).toBeNull();
		await declareRouteAccess("costs.read");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
	});

	it("does not let an inner check widen what the route declared", async () => {
		mockMembership.value = provider(30);
		on("/api/alerting/rules", "POST");
		await declareRouteAccess("alerts.manage");
		await declareRouteAccess("alerts.read");
		expect(await getCurrentUser()).toBeNull();
	});

	it("lets them write a finding", async () => {
		mockMembership.value = provider(30);
		on("/api/managed/findings", "POST");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
	});

	it("is nobody to nearly everything once the grant is revoked or expired", async () => {
		for (const membership of [provider(30, true), provider(-1)]) {
			mockMembership.value = membership;
			on("/api/alerting/events");
			expect(await getCurrentUser()).toBeNull();
			on("/api/organisation/current/org_b", "POST");
			expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
		}
	});

	it("fails closed without the middleware's path header", async () => {
		mockMembership.value = provider(30);
		on("", "");
		expect(await getCurrentUser()).toBeNull();
	});
});

describe("getCurrentUser for anybody else", () => {
	it("is unchanged for a member", async () => {
		mockMembership.value = { id: "ou_1", organisationId: "org_a", userId: "user_1", role: "member" };
		on("/api/alerting/rules", "POST");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
	});
});
