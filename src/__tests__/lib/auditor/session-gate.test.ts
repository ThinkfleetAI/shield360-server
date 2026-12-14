/**
 * @jest-environment node
 *
 * SHIELD: auditor access — getCurrentUser is where routes that check no
 * permission meet the Auditor rules: it answers nobody for an Auditor asking
 * for a route outside the evidence, and is unchanged for everybody else.
 */
const mockHeaders = new Map<string, string>();
jest.mock("next/headers", () => ({ headers: () => ({ get: (name: string) => mockHeaders.get(name.toLowerCase()) ?? null }) }));
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn(async () => ({ user: { id: "user_1" } })) }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/user", () => ({ getUserById: jest.fn(async ({ id }: { id: string }) => ({ id, email: "person@example.com" })) }));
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
		databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) },
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { getCurrentUser } from "@/lib/session";

const on = (path: string, method = "GET") => {
	mockHeaders.clear();
	mockHeaders.set("x-shield360-request-path", path);
	mockHeaders.set("x-shield360-request-method", method);
};

describe("getCurrentUser", () => {
	it("is nobody for an Auditor asking for costs, telemetry or settings, and themself for the evidence", async () => {
		mockMembership.value = {
			id: "ou_1",
			organisationId: "org_a",
			userId: "user_1",
			role: "auditor",
			accessExpiresAt: new Date(Date.now() + 86_400_000),
			scopeDatabaseConfigId: "cfg_a",
			accessExpiryRecordedAt: null,
			accessLastRecordedAt: new Date(),
		};
		for (const path of ["/api/costs/summary", "/api/telemetry/traces", "/api/organisation/org_a", "/api/vault/get"]) {
			on(path, "POST");
			expect(await getCurrentUser()).toBeNull();
		}
		on("/api/governance/controls");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
	});

	it("is unchanged for a member", async () => {
		mockMembership.value = { id: "ou_1", organisationId: "org_a", userId: "user_1", role: "member" };
		on("/api/costs/summary", "POST");
		expect(await getCurrentUser()).toEqual(expect.objectContaining({ id: "user_1" }));
	});
});
