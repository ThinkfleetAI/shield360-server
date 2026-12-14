/**
 * @jest-environment node
 *
 * SHIELD: what of a person the Microsoft 365 Copilot connector keeps, and
 * where it writes. Company licence holders are kept in full and tied to their
 * person page; guests and other domains only masked with a keyed hash, as AI
 * account identity keeps a personal account; with email capture off, only
 * the hash. Every write and delete names the tenant and the connector.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { connectorInstance: { findUnique: jest.fn(), update: jest.fn() }, organisationUser: { findMany: jest.fn(async () => []) } } }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [], err: null })) }));
jest.mock("@/lib/platform/spend/mirror-seats", () => ({ directoryOf: jest.fn(async () => new Map([["ada.lovelace@contoso.example", "ada"]])) }));
jest.mock("@/lib/platform/ai-accounts/settings", () => ({
	getAiAccountSettings: jest.fn(async () => ({ settings: { captureEmails: true, storePersonalEmails: false, anthropicOrgIds: [], chatgptWorkspaceIds: [], cursorTeamIds: [], emailDomains: ["contoso.example"] } })),
	getAccountHashKey: jest.fn(async () => "k".repeat(64)),
}));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}` }));

import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { deleteM365Data, identityContext, saveWatermarks, watermarksOf, writeM365Tenant } from "@/lib/platform/m365-copilot/write";
import { isCompanyIdentity, storePerson } from "@/lib/platform/m365-copilot/identity";
import type { M365Result } from "@/lib/platform/m365-copilot/source";

const dc = dataCollector as jest.Mock;
const db = prisma as unknown as { connectorInstance: { findUnique: jest.Mock; update: jest.Mock } };

const users: M365Result["users"] = [
	{ id: "1", upn: "ada.lovelace@contoso.example", displayName: "Ada Lovelace", mail: "ada.lovelace@contoso.example", enabled: true, guest: false, skuId: "x" },
	{ id: "3", upn: "sam_partner.example#ext#@contoso.example", displayName: "Sam Partner", mail: "sam@partner.example", enabled: true, guest: true, skuId: "x" },
];

const interaction = (upn: string, content = "") => ({
	source: "audit" as const,
	recordId: `r-${upn.length}-${content.length}`,
	upn,
	app: "word" as const,
	host: "Word",
	createdAt: "2026-10-13T09:00:00.000Z",
	threadId: "t",
	interactionType: "",
	prompts: 1,
	responses: 1,
	resources: 0,
	sensitivityLabels: [],
	policyHits: 0,
	jailbreak: false,
	xpia: false,
	webSearch: false,
	models: [],
	content,
});

const result = (patch: Partial<M365Result> = {}): M365Result => ({
	licences: [],
	users,
	seats: [],
	costs: [],
	activity: [
		{ upn: "ada.lovelace@contoso.example", displayName: "Ada Lovelace", app: "word", lastActivity: "2026-10-10", reportDate: "2026-10-12", concealed: false },
		{ upn: "someone@partner.example", displayName: "Someone", app: "chat", lastActivity: "2026-10-10", reportDate: "2026-10-12", concealed: false },
	],
	interactions: [interaction("ada.lovelace@contoso.example", "Summarize the board pack"), interaction("someone@partner.example")],
	watermarks: {},
	activityRead: true,
	concealed: false,
	notes: [],
	failures: [],
	...patch,
});

const inserts = (table: string) => dc.mock.calls.filter(([q, kind]) => kind === "insert" && q.table === table).flatMap(([q]) => q.values);
const commands = () => dc.mock.calls.filter(([, kind]) => kind === "command").map(([q]) => q.query as string);

beforeEach(() => dc.mockClear());

describe("identity", () => {
	it("treats member license holders and company domains as company, never guests", () => {
		const ctx = { members: new Set(["ada.lovelace@contoso.example"]), companyDomains: new Set(["contoso.example"]) };
		expect(isCompanyIdentity("Ada.Lovelace@contoso.example", ctx)).toBe(true);
		expect(isCompanyIdentity("new.starter@contoso.example", ctx)).toBe(true);
		expect(isCompanyIdentity("sam_partner.example#EXT#@contoso.example", ctx)).toBe(false);
		expect(isCompanyIdentity("someone@partner.example", ctx)).toBe(false);
	});

	it("keeps only the keyed hash when email capture is off", () => {
		const p = storePerson("ada.lovelace@contoso.example", {
			members: new Set(["ada.lovelace@contoso.example"]),
			companyDomains: new Set(),
			settings: { captureEmails: false, storePersonalEmails: false },
			hashKey: "k",
			directory: new Map(),
		});
		expect(p).toMatchObject({ user: "", userName: "", full: false });
		expect(p.userHash).toMatch(/^[0-9a-f]{32}$/);
	});

	it("keeps a concealed report id only as our own keyed hash", () => {
		const p = storePerson("3A1F8E6C3B5D4E2F9A0B1C2D3E4F5A6B", { members: new Set(), companyDomains: new Set(), settings: { captureEmails: true, storePersonalEmails: true }, hashKey: "k", directory: new Map() });
		expect(p.user).toBe("");
		expect(p.userHash).not.toContain("3a1f8e6c");
	});
});

describe("writeM365Tenant", () => {
	it("writes company people in full with their user name, others masked and hashed, content encrypted", async () => {
		const r = result();
		const ctx = await identityContext("org_a", "cfg_a", r);
		await writeM365Tenant("cfg_a", "spend:abc", r, ctx, new Date("2026-10-14T12:00:00Z"));
		const activity = inserts("shield360_m365_copilot_activity");
		expect(activity.map((a: Record<string, unknown>) => [a.user, a.user_name, a.display_name, a.database_config_id, a.connector_id])).toEqual([
			["ada.lovelace@contoso.example", "ada", "Ada Lovelace", "cfg_a", "spend:abc"],
			["s•••@partner.example", "", "", "cfg_a", "spend:abc"],
		]);
		expect(activity[1].user_hash).toMatch(/^[0-9a-f]{32}$/);
		const rows = inserts("shield360_m365_copilot_interactions");
		expect(rows[0].content).toBe("enc:Summarize the board pack");
		expect(rows[1]).toMatchObject({ user: "s•••@partner.example", user_name: "", content: "" });
		expect(JSON.stringify(rows)).not.toContain("someone@partner.example");
		// The replace is scoped to the tenant and the connector.
		expect(commands()).toEqual([expect.stringMatching(/DELETE FROM shield360_m365_copilot_activity WHERE .*database_config_id = 'cfg_a'.* AND connector_id = 'spend:abc' AND synced_at < '2026-10-14 12:00:00.000'/)]);
	});

	it("keeps the stored activity when the report was not read this run", async () => {
		const r = result({ activityRead: false, activity: [] });
		await writeM365Tenant("cfg_a", "spend:abc", r, await identityContext("org_a", "cfg_a", r), new Date());
		expect(inserts("shield360_m365_copilot_activity")).toEqual([]);
		expect(commands()).toEqual([]);
	});

	it("deletes only the connector's rows in the tenant", async () => {
		await deleteM365Data("cfg_a", "spend:abc");
		expect(commands()).toHaveLength(2);
		for (const q of commands()) expect(q).toMatch(/database_config_id = 'cfg_a'.*connector_id = 'spend:abc'/);
	});
});

describe("watermarks", () => {
	it("are kept beside the connector's other metadata and read back safely", async () => {
		db.connectorInstance.findUnique.mockResolvedValue({ metadata: JSON.stringify({ lastSync: { ok: true } }) });
		await saveWatermarks("spend:abc", { auditUntil: "2026-10-14T12:00:00.000Z" });
		const saved = JSON.parse(db.connectorInstance.update.mock.calls[0][0].data.metadata);
		expect(saved).toEqual({ lastSync: { ok: true }, m365: { auditUntil: "2026-10-14T12:00:00.000Z" } });
		expect(watermarksOf(JSON.stringify(saved))).toEqual({ auditUntil: "2026-10-14T12:00:00.000Z", exportUntil: undefined });
		expect(watermarksOf(JSON.stringify({ m365: { auditUntil: "'; DROP" } }))).toEqual({ auditUntil: undefined, exportUntil: undefined });
	});
});
