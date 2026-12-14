/**
 * @jest-environment node
 *
 * SHIELD: AI account identity's API. Reading the accounts needs "View
 * computers and people"; changing the settings needs the organisation role's
 * ai_accounts.manage; revealing a full personal email needs ai_accounts.reveal
 * (administrators and compliance officers, never an Auditor or a Viewer) and
 * the reveal plan, and every reveal attempt is audited with the reading's id,
 * never the email. Malformed JSON is a 400.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		aiAccountSettings: { findUnique: jest.fn(), upsert: jest.fn(), updateMany: jest.fn() },
		aiAccountIdentity: { findFirst: jest.fn(), findMany: jest.fn() },
		databaseConfig: { findUnique: jest.fn() },
		organisationUser: { findMany: jest.fn(async () => []) },
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
	organisationOfConfig: jest.fn(async () => "org_a"),
}));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_a"]) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/collector/queries", () => ({
	...jest.requireActual("@/lib/platform/collector/queries"),
	readCollector: jest.fn(async () => []),
}));
jest.mock("@/lib/platform/collector/cost", () => ({ loadUsageGroups: jest.fn(async () => []), priceGroup: jest.fn(() => ({ apiEquivalentCost: 0 })) }));
jest.mock("@/lib/platform/collector/pricing", () => ({ loadModelPrices: jest.fn(async () => []) }));
jest.mock("@/utils/crypto", () => ({
	encryptValue: (v: string) => `enc:${v}`,
	decryptValue: (v: string) => v.replace(/^enc:/, ""),
}));

import prisma from "@/lib/prisma";
import * as ListRoute from "@/app/api/visibility/ai-accounts/route";
import * as RevealRoute from "@/app/api/visibility/ai-accounts/reveal/route";
import * as SettingsRoute from "@/app/api/visibility/ai-accounts/settings/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { entitled } from "@/lib/rbac/entitlements";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const List = ListRoute as any;
const Reveal = RevealRoute as any;
const Settings = SettingsRoute as any;

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const db = prisma as unknown as {
	aiAccountSettings: { findUnique: jest.Mock; upsert: jest.Mock; updateMany: jest.Mock };
	aiAccountIdentity: { findFirst: jest.Mock; findMany: jest.Mock };
};
const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

function as(permissions: string[] | null) {
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null
	);
}

const url = (path: string) => `http://localhost${path}`;
const post = (path: string, body: string) => new Request(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body });
const put = (path: string, body: string) => new Request(url(path), { method: "PUT", headers: { "Content-Type": "application/json" }, body });
const get = (path: string) => new Request(url(path), { method: "GET" });

const READING_ID = "cm0abcdefghijklmnopqrstuv";
const PERSONAL_EMAIL = "jo.home@personal-mail.example";
const window = { timeLimit: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" } };

let stored: Record<string, unknown> | null;

beforeEach(() => {
	jest.clearAllMocks();
	mocked(entitled).mockResolvedValue(null);
	stored = null;
	db.aiAccountSettings.findUnique.mockImplementation(async () => stored);
	db.aiAccountSettings.upsert.mockImplementation(async ({ update }: { update: Record<string, unknown> }) => {
		stored = { ...(stored ?? {}), ...update, updatedAt: new Date() };
		return stored;
	});
	db.aiAccountIdentity.findFirst.mockResolvedValue({
		id: READING_ID,
		identifierFull: `enc:${PERSONAL_EMAIL}`,
		identifierStored: "full",
		identifierKind: "email",
		tool: "claude-code",
	});
	db.aiAccountIdentity.findMany.mockResolvedValue([
		{
			id: READING_ID,
			userName: "jo",
			hostName: "JO-MBP",
			tool: "claude-code",
			authMode: "account",
			planTier: "claude_max",
			vendorOrgId: "",
			vendorOrgName: "",
			identifierKind: "email",
			emailDomain: "personal-mail.example",
			identifierMasked: "j•••@personal-mail.example",
			identifierHash: "a".repeat(32),
			identifierFull: `enc:${PERSONAL_EMAIL}`,
			identifierStored: "full",
			keyHintHashes: [],
			accountKind: "personal",
			kindReason: "personal_plan",
			malformed: false,
			firstSeenAt: new Date("2026-09-01T00:00:00Z"),
			lastSeenAt: new Date("2026-09-30T00:00:00Z"),
		},
	]);
});

describe("POST /api/visibility/ai-accounts", () => {
	it("lists readings masked, with a reveal flag, for a member", async () => {
		as(role("member"));
		const res = (await List.POST(post("/api/visibility/ai-accounts", JSON.stringify(window)), {})) as FullResponse;
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.rows).toHaveLength(1);
		expect(body.data.rows[0]).toMatchObject({ kind: "personal", identifier: "j•••@personal-mail.example", revealable: true });
		expect(JSON.stringify(body)).not.toContain(PERSONAL_EMAIL);
		expect(body.data.canReveal).toBe(false);
		expect(body.data.summary.personal).toBe(1);
	});

	it("tells an administrator they may reveal", async () => {
		as(role("admin"));
		const body = await ((await List.POST(post("/api/visibility/ai-accounts", JSON.stringify(window)), {})) as FullResponse).json();
		expect(body.data.canReveal).toBe(true);
	});

	it("is refused without View computers and people", async () => {
		as(["organisation.read"]);
		const res = (await List.POST(post("/api/visibility/ai-accounts", JSON.stringify(window)), {})) as FullResponse;
		expect(res.status).toBe(403);
	});
});

describe("POST /api/visibility/ai-accounts/reveal", () => {
	it.each(["admin", "compliance"])("reveals the full email to %s and audits the reading id, not the email", async (key) => {
		as(role(key));
		const res = (await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: READING_ID })), {})) as FullResponse;
		expect(res.status).toBe(200);
		expect((await res.json()).data.value).toBe(PERSONAL_EMAIL);
		const record = audits().find((e) => e.action === "ai-accounts.identifier.reveal");
		expect(record).toMatchObject({ category: "access", targetType: "ai-account-identity", targetId: READING_ID });
		expect(JSON.stringify(audits())).not.toContain(PERSONAL_EMAIL);
		expect(db.aiAccountIdentity.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: READING_ID, databaseConfigId: "cfg_a" } }));
	});

	it.each(["auditor", "viewer", "member", "analyst"])("is refused to %s, and the refusal is audited", async (key) => {
		as(role(key));
		const res = (await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: READING_ID })), {})) as FullResponse;
		expect(res.status).toBe(403);
		expect(db.aiAccountIdentity.findFirst).not.toHaveBeenCalled();
		expect(audits().some((e) => e.action === "ai-accounts.identifier.reveal" && e.outcome === "denied")).toBe(true);
	});

	it("refuses malformed JSON and identifiers with a 400", async () => {
		as(role("admin"));
		expect(((await Reveal.POST(post("/api/visibility/ai-accounts/reveal", "{nope"), {})) as FullResponse).status).toBe(400);
		expect(((await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: "../x" })), {})) as FullResponse).status).toBe(400);
		expect(db.aiAccountIdentity.findFirst).not.toHaveBeenCalled();
	});

	it("needs the reveal plan", async () => {
		as(role("admin"));
		mocked(entitled).mockResolvedValue(FullResponse.json({ err: "upgrade", upgrade: true }, { status: 402 }));
		const res = (await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: READING_ID })), {})) as FullResponse;
		expect(res.status).toBe(402);
		expect(db.aiAccountIdentity.findFirst).not.toHaveBeenCalled();
	});

	it("says there is nothing to reveal when only the mask is kept, and 404s another environment's reading", async () => {
		as(role("admin"));
		db.aiAccountIdentity.findFirst.mockResolvedValueOnce({ id: READING_ID, identifierFull: null, identifierStored: "masked", identifierKind: "email", tool: "codex" });
		expect(((await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: READING_ID })), {})) as FullResponse).status).toBe(409);
		db.aiAccountIdentity.findFirst.mockResolvedValueOnce(null);
		expect(((await Reveal.POST(post("/api/visibility/ai-accounts/reveal", JSON.stringify({ id: READING_ID })), {})) as FullResponse).status).toBe(404);
	});
});

describe("/api/visibility/ai-accounts/settings", () => {
	it("shows the defaults to any member, with whether they may edit", async () => {
		as(role("member"));
		const body = await ((await Settings.GET(get("/api/visibility/ai-accounts/settings"), {})) as FullResponse).json();
		expect(body.data.settings).toMatchObject({ captureEmails: true, storePersonalEmails: false, anthropicOrgIds: [] });
		expect(body.data.canEdit).toBe(false);
	});

	it("lets a compliance officer approve organizations, audited with names and counts, never values", async () => {
		as(role("compliance"));
		const res = (await Settings.PUT(
			put("/api/visibility/ai-accounts/settings", JSON.stringify({ anthropicOrgIds: ["5B1F0C2E-7A4D-4E8B-9C1A-3D2E4F5A6B70"], emailDomains: ["@Acme.example"] })),
			{}
		)) as FullResponse;
		expect(res.status).toBe(200);
		expect(db.aiAccountSettings.upsert).toHaveBeenCalled();
		expect(stored).toMatchObject({ anthropicOrgIds: ["5b1f0c2e-7a4d-4e8b-9c1a-3d2e4f5a6b70"], emailDomains: ["acme.example"] });
		const record = audits().find((e) => e.action === "ai_accounts.settings.update");
		expect(record?.metadata).toMatchObject({ changed: ["anthropicOrgIds", "emailDomains"] });
		expect(JSON.stringify(record)).not.toContain("acme.example");
	});

	it.each(["auditor", "viewer", "member", "analyst"])("refuses a change from %s", async (key) => {
		as(role(key));
		const res = (await Settings.PUT(put("/api/visibility/ai-accounts/settings", JSON.stringify({ captureEmails: false })), {})) as FullResponse;
		expect(res.status).toBe(403);
		expect(db.aiAccountSettings.upsert).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and invalid identifiers with a 400", async () => {
		as(role("admin"));
		expect(((await Settings.PUT(put("/api/visibility/ai-accounts/settings", "{"), {})) as FullResponse).status).toBe(400);
		expect(((await Settings.PUT(put("/api/visibility/ai-accounts/settings", JSON.stringify({ cursorTeamIds: ["abc"] })), {})) as FullResponse).status).toBe(400);
		expect(((await Settings.PUT(put("/api/visibility/ai-accounts/settings", JSON.stringify({ captureEmails: "yes" })), {})) as FullResponse).status).toBe(400);
		expect(db.aiAccountSettings.upsert).not.toHaveBeenCalled();
	});

	it("needs the reveal plan to keep personal emails in full", async () => {
		as(role("admin"));
		mocked(entitled).mockResolvedValue(FullResponse.json({ err: "upgrade", upgrade: true }, { status: 402 }));
		const res = (await Settings.PUT(put("/api/visibility/ai-accounts/settings", JSON.stringify({ storePersonalEmails: true })), {})) as FullResponse;
		expect(res.status).toBe(402);
		expect(db.aiAccountSettings.upsert).not.toHaveBeenCalled();
	});
});

describe("the device policy's aiAccountEmails", () => {
	const { accountEmailsAllowed } = jest.requireActual("@/lib/platform/ai-accounts/policy");

	it("lets collectors send emails by default, and stops them when capture is off", async () => {
		expect(await accountEmailsAllowed("cfg_a")).toBe(true);
		stored = { captureEmails: false, storePersonalEmails: false, anthropicOrgIds: [], chatgptWorkspaceIds: [], cursorTeamIds: [], emailDomains: [] };
		expect(await accountEmailsAllowed("cfg_a")).toBe(false);
	});
});
