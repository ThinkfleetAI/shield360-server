/**
 * @jest-environment node
 */
jest.mock("@/lib/edition", () => ({ isCloudEdition: jest.fn(() => false) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
const prisma = { user: { findUnique: jest.fn() } };
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: prisma }));

import { isCloudEdition } from "@/lib/edition";
import { getCurrentUser } from "@/lib/session";
import {
	canManageDataStore,
	isPlatformAdminUser,
	managedDataStore,
	platformAdminUserIds,
	platformAdmins,
	platformAdminsConfigured,
	refuseManagedDataStoreChange,
} from "@/lib/access/platform-admin";

const cloud = isCloudEdition as jest.Mock;
const user = getCurrentUser as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	cloud.mockReturnValue(false);
	delete process.env.SHIELD360_PLATFORM_ADMINS;
	delete process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS;
	prisma.user.findUnique.mockResolvedValue(null);
	jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("platform administrators", () => {
	const trusted = (overrides: Record<string, unknown> = {}) =>
		prisma.user.findUnique.mockResolvedValue({ emailVerified: new Date(), _count: { scimUsers: 0 }, ...overrides });

	it("are named by immutable user id", async () => {
		const env = { SHIELD360_PLATFORM_ADMIN_USER_IDS: " user-1, user-2 ,, " };
		expect(Array.from(platformAdminUserIds(env))).toEqual(["user-1", "user-2"]);
		expect(platformAdminsConfigured(env)).toBe(true);
		await expect(isPlatformAdminUser({ id: "user-1", email: "anyone@acme.test" }, env)).resolves.toBe(true);
		await expect(isPlatformAdminUser({ id: "user-3", email: "ops@shield360.ai" }, env)).resolves.toBe(false);
		await expect(isPlatformAdminUser(null, env)).resolves.toBe(false);
		expect(prisma.user.findUnique).not.toHaveBeenCalled();
	});

	it("ignores emails once user ids are configured", async () => {
		trusted();
		const env = { SHIELD360_PLATFORM_ADMIN_USER_IDS: "user-1", SHIELD360_PLATFORM_ADMINS: "ops@shield360.ai" };
		await expect(isPlatformAdminUser({ id: "user-9", email: "ops@shield360.ai" }, env)).resolves.toBe(false);
	});

	it("keeps the email list, case and spacing aside, for staff notifications", () => {
		const env = { SHIELD360_PLATFORM_ADMINS: " Ops@Shield360.ai, ryan@shield360.ai ,, " };
		expect(Array.from(platformAdmins(env))).toEqual(["ops@shield360.ai", "ryan@shield360.ai"]);
	});

	it("with only emails configured, admits a verified, non-SCIM account and warns that emails are deprecated", async () => {
		trusted();
		const env = { SHIELD360_PLATFORM_ADMINS: "ops@shield360.ai" };
		await expect(isPlatformAdminUser({ id: "u1", email: "OPS@shield360.ai" }, env)).resolves.toBe(true);
		await expect(isPlatformAdminUser({ id: "u2", email: "someone@acme.test" }, env)).resolves.toBe(false);
		expect(prisma.user.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "u1" } }));
		expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/deprecated/));
	});

	it("with only emails configured, refuses an account whose email no provider verified", async () => {
		trusted({ emailVerified: null });
		await expect(isPlatformAdminUser({ id: "u1", email: "ops@shield360.ai" }, { SHIELD360_PLATFORM_ADMINS: "ops@shield360.ai" })).resolves.toBe(false);
	});

	it("with only emails configured, refuses an account a SCIM provider points at", async () => {
		trusted({ _count: { scimUsers: 1 } });
		await expect(isPlatformAdminUser({ id: "u1", email: "ops@shield360.ai" }, { SHIELD360_PLATFORM_ADMINS: "ops@shield360.ai" })).resolves.toBe(false);
	});

	it("is nobody when nothing is configured", async () => {
		expect(platformAdminsConfigured({})).toBe(false);
		await expect(isPlatformAdminUser({ id: "u1", email: "ryan@shield360.ai" }, {})).resolves.toBe(false);
	});
});

describe("the managed data store", () => {
	it("is only the cloud edition's", () => {
		expect(managedDataStore()).toBe(false);
		cloud.mockReturnValue(true);
		expect(managedDataStore()).toBe(true);
	});

	it("lets an installed deployment change its own data store", async () => {
		await expect(refuseManagedDataStoreChange()).resolves.toBeNull();
		await expect(canManageDataStore()).resolves.toBe(true);
		expect(user).not.toHaveBeenCalled();
	});

	it("refuses a customer in the cloud with 403", async () => {
		cloud.mockReturnValue(true);
		user.mockResolvedValue({ id: "u-cust", email: "someone@acme.test" });
		const refusal = await refuseManagedDataStoreChange();
		expect(refusal?.status).toBe(403);
		await expect(refusal!.json()).resolves.toEqual({ err: expect.stringMatching(/managed by the platform/) });
		await expect(canManageDataStore()).resolves.toBe(false);
	});

	it("refuses a caller with no session in the cloud", async () => {
		cloud.mockReturnValue(true);
		user.mockResolvedValue(null);
		expect((await refuseManagedDataStoreChange())?.status).toBe(403);
	});

	it("lets a platform administrator through in the cloud", async () => {
		cloud.mockReturnValue(true);
		process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "admin-1";
		user.mockResolvedValue({ id: "admin-1", email: "ops@shield360.ai" });
		await expect(refuseManagedDataStoreChange()).resolves.toBeNull();
		await expect(canManageDataStore()).resolves.toBe(true);
	});
});
