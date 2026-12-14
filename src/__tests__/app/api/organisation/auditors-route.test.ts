/**
 * @jest-environment node
 *
 * SHIELD: auditor access — inviting an Auditor: only somebody who may manage
 * members; malformed JSON, a missing or too-distant expiry and an environment
 * of another organisation are refused; somebody with an account becomes an
 * Auditor of one environment and one project at once, anybody else gets an
 * invitation carrying both; the invitation is audited without the address;
 * existing members and more than ten active Auditors are refused; and an
 * accepted invitation becomes the Auditor membership, or nothing once expired.
 */
type Row = Record<string, any>;
const mockStore: { users: Row[]; members: Row[]; invites: Row[]; projectUsers: Row[]; configUsers: Row[] } = {
	users: [],
	members: [],
	invites: [],
	projectUsers: [],
	configUsers: [],
};
const configs: Record<string, Row> = {
	cfg_a: { id: "cfg_a", name: "Default DB", environment: "production", projectId: "proj_a", project: { organisationId: "org_a", name: "Payments" } },
	cfg_x: { id: "cfg_x", name: "Other", environment: "production", projectId: "proj_x", project: { organisationId: "org_x", name: "Theirs" } },
};
const mockDb: Row = {
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: Row }) => configs[where.id] ?? null),
		findMany: jest.fn(async () => Object.values(configs).filter((c) => c.project.organisationId === "org_a").map((c) => ({ id: c.id, environment: c.environment, project: { id: c.projectId, name: c.project.name } }))),
	},
	user: { findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.users.find((u) => u.email === where.email) ?? null) },
	organisationUser: {
		count: jest.fn(async ({ where }: { where: Row }) => mockStore.members.filter((m) => m.organisationId === where.organisationId && m.role === where.role && m.accessExpiresAt > where.accessExpiresAt.gt).length),
		findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.members.find((m) => m.organisationId === where.organisationId_userId.organisationId && m.userId === where.organisationId_userId.userId) ?? null),
		findMany: jest.fn(async () => []),
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `ou_${mockStore.members.length}`, createdAt: new Date(), ...data };
			mockStore.members.push(row);
			return row;
		}),
	},
	organisationInvitedUser: {
		count: jest.fn(async ({ where }: { where: Row }) => mockStore.invites.filter((i) => i.organisationId === where.organisationId && i.role === where.role && i.accessExpiresAt > where.accessExpiresAt.gt).length),
		findUnique: jest.fn(async ({ where }: { where: Row }) => mockStore.invites.find((i) => i.organisationId === where.organisationId_email.organisationId && i.email === where.organisationId_email.email) ?? null),
		findMany: jest.fn(async () => []),
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `inv_${mockStore.invites.length}`, createdAt: new Date(), ...data };
			mockStore.invites.push(row);
			return row;
		}),
	},
	projectUser: { create: jest.fn(async ({ data }: { data: Row }) => mockStore.projectUsers.push(data)) },
	databaseConfigUser: { upsert: jest.fn(async ({ create }: { create: Row }) => mockStore.configUsers.push(create)) },
};
mockDb.$transaction = jest.fn(async (fn: (tx: Row) => unknown) => fn(mockDb));
// The per-organisation advisory lock the limit is counted under.
mockDb.$executeRaw = jest.fn(async () => 1);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/tenancy/platform-config", () => ({ refusesPlatformConfigLink: jest.fn(async () => false) }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "admin_1", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Auditors from "@/app/api/organisation/auditors/route";
import { acceptAuditorInvitation } from "@/lib/auditor/invite";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import getMessage from "@/constants/messages";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "admin_1", organisationId: "org_a", roleKey: "x", permissions: new Set(permissions), organisationPermissions: new Set(permissions) });
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const post = (body: string) => new Request("http://localhost/api/organisation/auditors", { method: "POST", body, headers: { "Content-Type": "application/json" } });
const invite = async (body: Row) => (await Auditors.POST(post(JSON.stringify(body)))) as unknown as FullResponse;

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.users = [{ id: "user_known", email: "known@firm.example" }];
	mockStore.members = [{ id: "ou_admin", organisationId: "org_a", userId: "admin_1", role: "admin", accessExpiresAt: null }];
	mockStore.invites = [];
	mockStore.projectUsers = [];
	mockStore.configUsers = [];
	as(role("admin"));
});

describe("who may invite", () => {
	it("refuses somebody who may not manage members", async () => {
		as(role("compliance"));
		expect((await invite({ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) })).status).toBe(403);
		as(role("auditor"));
		expect((await invite({ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) })).status).toBe(403);
		expect(mockStore.invites).toHaveLength(0);
	});
});

describe("what is refused", () => {
	it("malformed JSON, a missing or too-distant expiry, and a bad address, with 400", async () => {
		expect(((await Auditors.POST(post("{nope"))) as unknown as FullResponse).status).toBe(400);
		for (const body of [
			{ email: "a@firm.example", databaseConfigId: "cfg_a" },
			{ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(-1) },
			{ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(200) },
			{ email: "not-an-email", databaseConfigId: "cfg_a", expiresOn: day(30) },
			{ email: "a@firm.example", databaseConfigId: "cfg a; drop", expiresOn: day(30) },
		]) {
			expect((await invite(body)).status).toBe(400);
		}
		expect(mockStore.invites).toHaveLength(0);
	});

	it("an environment of another organization", async () => {
		const response = await invite({ email: "a@firm.example", databaseConfigId: "cfg_x", expiresOn: day(30) });
		expect(response.status).toBe(404);
		expect(((await response.json()) as Row).err).toBe(getMessage().AUDITOR_INVALID_ENVIRONMENT);
	});

	it("somebody already a member", async () => {
		mockStore.members.push({ id: "ou_k", organisationId: "org_a", userId: "user_known", role: "member" });
		expect((await invite({ email: "known@firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) })).status).toBe(409);
	});

	it("more than ten auditors with access at once", async () => {
		for (let i = 0; i < 10; i++) mockStore.invites.push({ id: `i${i}`, organisationId: "org_a", email: `x${i}@f.example`, role: "auditor", accessExpiresAt: new Date(Date.now() + 86_400_000) });
		expect((await invite({ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) })).status).toBe(409);
	});

	it("counts the limit inside one transaction, under a per-organization lock taken first", async () => {
		await invite({ email: "a@firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) });
		expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
		const [strings, key] = mockDb.$executeRaw.mock.calls[0];
		expect(strings.join("?")).toContain("pg_advisory_xact_lock");
		expect(key).toBe("shield360.auditor-invite.org_a");
		const lockedAt = mockDb.$executeRaw.mock.invocationCallOrder[0];
		expect(lockedAt).toBeLessThan(mockDb.organisationUser.count.mock.invocationCallOrder[0]);
		expect(lockedAt).toBeLessThan(mockDb.organisationInvitedUser.create.mock.invocationCallOrder[0]);
	});
});

describe("inviting", () => {
	it("makes somebody with an account an Auditor of one environment and one project, with the expiry", async () => {
		const response = await invite({ email: "Known@Firm.example", databaseConfigId: "cfg_a", expiresOn: day(30) });
		expect(response.status).toBe(201);
		const member = mockStore.members.find((m) => m.userId === "user_known")!;
		expect(member).toEqual(
			expect.objectContaining({ organisationId: "org_a", role: "auditor", roleId: null, scopeDatabaseConfigId: "cfg_a", currentProjectId: "proj_a" })
		);
		expect(member.accessExpiresAt.toISOString().slice(0, 10)).toBe(day(30));
		expect(mockStore.projectUsers).toEqual([expect.objectContaining({ projectId: "proj_a", userId: "user_known" })]);
		expect(mockStore.configUsers).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", userId: "user_known", canEdit: false, canShare: false, canDelete: false })]);
	});

	it("invites anybody else, and audits it without the address", async () => {
		const response = await invite({ email: "new@firm.example", databaseConfigId: "cfg_a", expiresOn: day(90) });
		expect(response.status).toBe(201);
		expect(mockStore.invites).toEqual([expect.objectContaining({ email: "new@firm.example", role: "auditor", scopeDatabaseConfigId: "cfg_a", invitedByUserId: "admin_1" })]);
		const [event, actor] = mocked(writeAuditEvent).mock.calls[0];
		expect(event).toEqual(expect.objectContaining({ action: "auditor.invite", targetType: "auditor_access", metadata: expect.objectContaining({ tenantId: "cfg_a", added: false }) }));
		expect(JSON.stringify(event)).not.toContain("new@firm.example");
		expect(actor).toEqual(expect.objectContaining({ organisationId: "org_a" }));
	});
});

describe("accepting", () => {
	it("makes the Auditor membership, or nothing once the invitation's access has ended", async () => {
		expect(await acceptAuditorInvitation({ organisationId: "org_a", accessExpiresAt: new Date(Date.now() + 86_400_000), scopeDatabaseConfigId: "cfg_a" }, "user_new")).toBe("added");
		expect(mockStore.members.find((m) => m.userId === "user_new")).toEqual(expect.objectContaining({ role: "auditor", scopeDatabaseConfigId: "cfg_a" }));
		expect(await acceptAuditorInvitation({ organisationId: "org_a", accessExpiresAt: new Date(Date.now() - 1000), scopeDatabaseConfigId: "cfg_a" }, "user_late")).toBe("ended");
		expect(await acceptAuditorInvitation({ organisationId: "org_a", accessExpiresAt: new Date(Date.now() + 86_400_000), scopeDatabaseConfigId: "cfg_x" }, "user_wrong")).toBe("ended");
		expect(mockStore.members.some((m) => m.userId === "user_late" || m.userId === "user_wrong")).toBe(false);
	});

	const live = { id: "inv_stale", organisationId: "org_a", accessExpiresAt: new Date(Date.now() + 86_400_000), scopeDatabaseConfigId: "cfg_a" };

	it("refuses somebody who is already a member, leaves their membership untouched and audits it without the address", async () => {
		const before = JSON.parse(JSON.stringify(mockStore.members));
		expect(await acceptAuditorInvitation(live, "admin_1")).toBe("already_member");
		expect(JSON.parse(JSON.stringify(mockStore.members))).toEqual(before);
		expect(mockDb.organisationUser.create).not.toHaveBeenCalled();
		expect(mockDb.projectUser.create).not.toHaveBeenCalled();
		expect(mockDb.databaseConfigUser.upsert).not.toHaveBeenCalled();
		const [event, actor] = mocked(writeAuditEvent).mock.calls[0];
		expect(event).toEqual(expect.objectContaining({ action: "auditor.invitation.refused", outcome: "denied", targetId: "inv_stale", metadata: expect.objectContaining({ reason: "already_member" }) }));
		expect(JSON.stringify(event)).not.toContain("@");
		expect(actor).toEqual(expect.objectContaining({ actorId: "admin_1", organisationId: "org_a" }));
	});

	it("refuses the same way when the membership appears between the check and the insert", async () => {
		mockDb.organisationUser.findUnique.mockResolvedValueOnce(null);
		mockDb.organisationUser.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
		expect(await acceptAuditorInvitation(live, "admin_1")).toBe("already_member");
		expect(mockStore.members.find((m) => m.userId === "admin_1")).toEqual(expect.objectContaining({ role: "admin", accessExpiresAt: null }));
	});

	it("does not swallow a unique violation that is not a concurrent membership", async () => {
		mockDb.organisationUser.create.mockRejectedValueOnce(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
		await expect(acceptAuditorInvitation(live, "user_fresh")).rejects.toThrow("Unique constraint failed");
		expect(writeAuditEvent).not.toHaveBeenCalled();
	});
});

describe("listing", () => {
	it("gives the form its environments and limits", async () => {
		const body = await ((await Auditors.GET(new Request("http://localhost/api/organisation/auditors"))) as unknown as FullResponse).json() as Row;
		expect(body.data.environments).toEqual([{ databaseConfigId: "cfg_a", environment: "production", projectId: "proj_a", projectName: "Payments" }]);
		expect(body.data.maxDays).toBe(180);
		expect(body.data.maxActive).toBe(10);
	});
});
