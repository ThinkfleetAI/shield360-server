/**
 * @jest-environment node
 *
 * SHIELD: AI account identity — what a collector's reading is stored as, the
 * alert (once, tool and plan only, never the email), retention, the read
 * model, governance counts and the evidence package's masked rows.
 */
const mockDb = {
	aiAccountIdentity: {
		upsert: jest.fn(),
		updateMany: jest.fn(),
		deleteMany: jest.fn(async () => ({ count: 0 })),
		findMany: jest.fn(),
	},
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}`, decryptValue: (v: string) => v.replace(/^enc:/, "") }));

import { emptyCompanyFacts, type CompanyFacts } from "@/lib/platform/ai-accounts/classify";
import { accountHash } from "@/lib/platform/ai-accounts/email";
import { splitAccountIdentity } from "@/lib/platform/ai-accounts/events";
import { accountsCsv, accountsEvidence, maskedOnly } from "@/lib/platform/ai-accounts/evidence";
import { parseReading, pruneAccountIdentities, recordAccountIdentities, resetAccountIdentityPrune, storedReading, type RecordDeps } from "@/lib/platform/ai-accounts/ingest";
import { listAccountIdentities, reclassify, summariseAccounts } from "@/lib/platform/ai-accounts/read";
import { accountSignals } from "@/lib/platform/ai-accounts/signals";
import { settingsFromRow } from "@/lib/platform/ai-accounts/settings";
import { alertKinds } from "@/lib/alerts/kinds";

const NOW = new Date("2026-10-13T12:00:00Z");
const RESOURCE = { "user.name": "jo", "host.name": "JO-MBP", "os.type": "darwin" };
const event = (attrs: Record<string, unknown>) => ({ name: "shield360.collector.account_identity", time: "2026-10-13T11:00:00Z", attrs });
const CLAUDE_MAX = {
	"shield360.tool.name": "claude-code",
	"shield360.account.auth_mode": "account",
	"shield360.account.email": "Jo.Home@personal-mail.example",
	"shield360.account.plan": "claude_max",
	"shield360.account.org_id": "11111111-1111-4111-8111-111111111111",
	"shield360.account.org_name": "jo.home@personal-mail.example's Organization",
	"shield360.account.source": "~/.claude.json",
	"shield360.account.reader_version": 1,
};
const companyFacts = (): CompanyFacts => ({ ...emptyCompanyFacts(), emailDomains: new Set(["acme.example"]), chatgptWorkspaceIds: new Set(["ws-acme"]) });
const settings = settingsFromRow(null);

describe("splitAccountIdentity", () => {
	it("takes account readings out of a batch and leaves the rest for ClickHouse", () => {
		const usage = { name: "shield360.collector.usage", attrs: {} };
		const { identity, rest } = splitAccountIdentity([usage, event(CLAUDE_MAX)]);
		expect(identity).toHaveLength(1);
		expect(rest).toEqual([usage]);
	});
});

describe("parseReading", () => {
	it("validates a reading and takes the person and machine from the resource", () => {
		const r = parseReading(event(CLAUDE_MAX), RESOURCE, NOW)!;
		expect(r).toMatchObject({ userName: "jo", hostName: "JO-MBP", tool: "claude-code", authMode: "account", plan: "claude_max", email: "jo.home@personal-mail.example", readerVersion: 1 });
		expect(r.at.toISOString()).toBe("2026-10-13T11:00:00.000Z");
	});

	it("refuses unknown tools, readings without a person, and clamps what it keeps", () => {
		expect(parseReading(event({ ...CLAUDE_MAX, "shield360.tool.name": "notepad" }), RESOURCE, NOW)).toBeNull();
		expect(parseReading(event(CLAUDE_MAX), { "host.name": "x" }, NOW)).toBeNull();
		const r = parseReading(
			{ ...event({ ...CLAUDE_MAX, "shield360.account.org_id": "x'; DROP TABLE", "shield360.account.email": "not an email", "shield360.account.auth_mode": "root" }), time: "2099-01-01T00:00:00Z" },
			RESOURCE,
			NOW
		)!;
		expect(r).toMatchObject({ orgId: "", email: "", authMode: "" });
		expect(r.at).toEqual(NOW);
	});

	it("keeps API keys as hint hashes only", () => {
		const r = parseReading(
			event({ "shield360.tool.name": "codex", "shield360.account.auth_mode": "api_key", "shield360.key_fingerprints": JSON.stringify([{ provider: "openai", variable: "CODEX_AUTH_JSON", hintHash: "abcdabcdabcdabcd" }, { hint: "sk-...WXYZ" }]) }),
			RESOURCE,
			NOW
		)!;
		expect(r.keyHintHashes).toEqual(["abcdabcdabcdabcd"]);
	});
});

describe("storedReading", () => {
	it("stores a personal Claude Max account masked with the organization's hash, and drops the email-shaped organization name", () => {
		const data = storedReading(parseReading(event(CLAUDE_MAX), RESOURCE, NOW)!, companyFacts(), settings, "org-key");
		expect(data).toMatchObject({
			accountKind: "personal",
			kindReason: "personal_plan",
			identifierStored: "masked",
			identifierMasked: "j•••@personal-mail.example",
			identifierFull: null,
			vendorOrgName: "",
			emailDomain: "personal-mail.example",
			planTier: "claude_max",
		});
		expect(data.identifierHash).toBe(accountHash("org-key", "email", "jo.home@personal-mail.example"));
		expect(data.accountKey).toBe(data.identifierHash);
		expect(JSON.stringify(data)).not.toContain("jo.home@");
	});

	it("stores a company account's work email in full, encrypted, and its organization name", () => {
		const r = parseReading(event({ "shield360.tool.name": "codex", "shield360.account.auth_mode": "account", "shield360.account.email": "sam@acme.example", "shield360.account.plan": "business", "shield360.account.org_id": "ws-acme", "shield360.account.org_name": "Acme" }), RESOURCE, NOW)!;
		const data = storedReading(r, companyFacts(), settings, "org-key");
		expect(data).toMatchObject({ accountKind: "company", identifierStored: "full", identifierFull: "enc:sam@acme.example", vendorOrgName: "Acme" });
	});

	it("keeps only the domain and the collector's hash when the collector sent no email (capture off)", () => {
		const r = parseReading(
			event({
				"shield360.tool.name": "claude-code",
				"shield360.account.auth_mode": "account",
				"shield360.account.plan": "claude_team",
				"shield360.account.email_domain": "ACME.example",
				"shield360.account.identifier_hash": "c".repeat(32),
				"shield360.account.identifier_kind": "email",
			}),
			RESOURCE,
			NOW
		)!;
		const data = storedReading(r, companyFacts(), { captureEmails: false, storePersonalEmails: false } as never, "org-key");
		expect(data).toMatchObject({ accountKind: "company", kindReason: "company_domain", identifierStored: "hash", identifierHash: "c".repeat(32), identifierMasked: "", identifierFull: null, emailDomain: "acme.example", accountKey: "c".repeat(32) });
		// A malformed hash or domain is dropped, not kept.
		const bad = parseReading(event({ "shield360.tool.name": "codex", "shield360.account.identifier_hash": "zz", "shield360.account.email_domain": "not a domain" }), RESOURCE, NOW)!;
		expect([bad.identifierHash, bad.emailDomain]).toEqual(["", ""]);
	});

	it("keeps an account with no identifier under a key made of its mode, organization and plan", () => {
		const r = parseReading(event({ "shield360.tool.name": "cursor", "shield360.account.auth_mode": "account", "shield360.account.plan": "pro" }), RESOURCE, NOW)!;
		expect(storedReading(r, companyFacts(), settings, "").accountKey).toBe("account:-:pro");
	});
});

describe("recordAccountIdentities", () => {
	const emit = jest.fn(async () => undefined);
	const deps = (patch: Partial<RecordDeps> = {}): RecordDeps => ({
		organisationOf: async () => "org_a",
		settingsOf: async () => settings,
		hashKeyOf: async () => "org-key",
		factsOf: async () => companyFacts(),
		emit,
		now: () => NOW,
		...patch,
	});

	beforeEach(() => {
		jest.clearAllMocks();
		resetAccountIdentityPrune();
		mockDb.aiAccountIdentity.upsert.mockResolvedValue({ id: "r1", accountKind: "personal", alertedAt: null });
		mockDb.aiAccountIdentity.updateMany.mockResolvedValue({ count: 1 });
	});

	it("upserts per environment, person, machine, tool and account, and alerts once with the tool and plan only", async () => {
		const kept = await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "dev_1", resource: RESOURCE, events: [event(CLAUDE_MAX)] }, deps());
		expect(kept).toBe(1);
		const args = mockDb.aiAccountIdentity.upsert.mock.calls[0][0];
		expect(args.where.databaseConfigId_userName_hostName_tool_accountKey).toMatchObject({ databaseConfigId: "cfg_a", userName: "jo", hostName: "JO-MBP", tool: "claude-code" });
		expect(args.update.lastSeenAt).toEqual(new Date("2026-10-13T11:00:00Z"));
		expect(args.update.firstSeenAt).toBeUndefined();
		expect(mockDb.aiAccountIdentity.updateMany).toHaveBeenCalledWith({ where: { id: "r1", alertedAt: null }, data: { alertedAt: NOW } });
		expect(emit).toHaveBeenCalledTimes(1);
		const alert = (emit.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
		expect(alert).toMatchObject({ kind: "ai_accounts.personal_in_use", organisationId: "org_a", databaseConfigId: "cfg_a", severity: "warning" });
		expect(String(alert.title)).toContain("Claude Code");
		expect(String(alert.title)).toContain("claude_max");
		const text = JSON.stringify(alert);
		for (const leaked of ["personal-mail", "jo.home", "JO-MBP", "\"jo\""]) expect(text).not.toContain(leaked);
	});

	it("does not alert twice for a reading already alerted, or when another pod claimed it", async () => {
		mockDb.aiAccountIdentity.upsert.mockResolvedValueOnce({ id: "r1", accountKind: "personal", alertedAt: NOW });
		await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "dev_1", resource: RESOURCE, events: [event(CLAUDE_MAX)] }, deps());
		mockDb.aiAccountIdentity.updateMany.mockResolvedValueOnce({ count: 0 });
		await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "dev_1", resource: RESOURCE, events: [event(CLAUDE_MAX)] }, deps());
		expect(emit).not.toHaveBeenCalled();
	});

	it("does not alert for a company account", async () => {
		mockDb.aiAccountIdentity.upsert.mockResolvedValue({ id: "r2", accountKind: "company", alertedAt: null });
		await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "dev_1", resource: RESOURCE, events: [event(CLAUDE_MAX)] }, deps());
		expect(emit).not.toHaveBeenCalled();
	});

	it("does nothing for an empty batch and drops readings it cannot place", async () => {
		expect(await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "d", resource: RESOURCE, events: [] }, deps())).toBe(0);
		expect(await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "d", resource: {}, events: [event(CLAUDE_MAX)] }, deps())).toBe(0);
		expect(mockDb.aiAccountIdentity.upsert).not.toHaveBeenCalled();
	});

	it("deletes readings not seen for a year, at most once an hour per environment", async () => {
		await pruneAccountIdentities("cfg_a", NOW);
		expect(mockDb.aiAccountIdentity.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg_a", lastSeenAt: { lt: new Date(NOW.getTime() - 365 * 86_400_000) } } });
		await pruneAccountIdentities("cfg_a", new Date(NOW.getTime() + 60_000));
		expect(mockDb.aiAccountIdentity.deleteMany).toHaveBeenCalledTimes(1);
	});
});

const stored = (patch: Record<string, unknown>) => ({
	id: "r1",
	userName: "jo",
	hostName: "JO-MBP",
	tool: "claude-code",
	authMode: "account",
	planTier: "claude_team",
	vendorOrgId: "org-x",
	vendorOrgName: "Acme",
	identifierKind: "email",
	emailDomain: "acme.example",
	identifierMasked: "j•••@acme.example",
	identifierHash: "f".repeat(32),
	identifierFull: "enc:jo@acme.example",
	identifierStored: "full",
	keyHintHashes: [],
	accountKind: "other_org",
	kindReason: "other_org",
	malformed: false,
	firstSeenAt: new Date("2026-10-01T00:00:00Z"),
	lastSeenAt: new Date("2026-10-12T00:00:00Z"),
	...patch,
});

describe("listAccountIdentities", () => {
	const deps = { decrypt: (v: string) => v.replace(/^enc:/, ""), spend: async () => new Map([["jo\u0000JO-MBP\u0000claude-code", { listSpend: 12.345, responses: 7 }]]) };

	it("re-classifies against the current settings, shows a company email in full and prices the sessions", async () => {
		mockDb.aiAccountIdentity.findMany.mockResolvedValue([stored({ emailDomain: "other.example" })]);
		const before = await listAccountIdentities("cfg_a", {}, deps, companyFacts());
		expect(before[0]).toMatchObject({ kind: "other_org", identifier: "j•••@acme.example", vendorOrgName: "" });
		const approved = { ...companyFacts(), anthropicOrgIds: new Set(["org-x"]) };
		const after = await listAccountIdentities("cfg_a", {}, deps, approved);
		expect(after[0]).toMatchObject({ kind: "company", identifier: "jo@acme.example", revealable: false, vendorOrgName: "Acme", listSpend: 12.35, responses: 7 });
	});

	it("never decrypts a personal email for the list; it is revealable instead", async () => {
		mockDb.aiAccountIdentity.findMany.mockResolvedValue([stored({ planTier: "claude_max", identifierFull: "enc:jo@gmail.com", identifierMasked: "j•••@gmail.com", emailDomain: "gmail.com" })]);
		const decrypt = jest.fn((v: string) => v);
		const rows = await listAccountIdentities("cfg_a", {}, { ...deps, decrypt }, companyFacts());
		expect(rows[0]).toMatchObject({ kind: "personal", identifier: "j•••@gmail.com", revealable: true });
		expect(decrypt).not.toHaveBeenCalled();
		expect(JSON.stringify(rows)).not.toContain("jo@gmail.com");
	});

	it("narrows to one person, one machine, or the risky accounts", async () => {
		mockDb.aiAccountIdentity.findMany.mockResolvedValue([stored({ emailDomain: "agency.example" }), stored({ id: "r2", planTier: "claude_team", emailDomain: "acme.example", vendorOrgId: "" })]);
		const rows = await listAccountIdentities("cfg_a", { userName: "jo", hostName: "JO-MBP", riskOnly: true }, deps, companyFacts());
		expect(mockDb.aiAccountIdentity.findMany.mock.lastCall![0].where).toEqual({ databaseConfigId: "cfg_a", userName: "jo", hostName: "JO-MBP" });
		expect(rows.map((r) => r.id)).toEqual(["r1"]);
	});

	it("keeps a Copilot reading's kind as read: its login is not kept unmasked to judge again", () => {
		expect(reclassify(stored({ tool: "copilot", accountKind: "personal", kindReason: "no_company_seat" }) as never, companyFacts())).toEqual({ kind: "personal", reason: "no_company_seat" });
	});
});

describe("governance counts and evidence", () => {
	const rows = [
		{ tool: "claude-code", kind: "personal" as const, userName: "jo", hostName: "A", planTier: "claude_max", firstSeenAt: "2026-10-01T00:00:00.000Z", lastSeenAt: "2026-10-12T00:00:00.000Z" },
		{ tool: "claude-code", kind: "personal" as const, userName: "Jo", hostName: "B", planTier: "claude_pro", firstSeenAt: "2026-09-20T00:00:00.000Z", lastSeenAt: "2026-10-10T00:00:00.000Z" },
		{ tool: "cursor", kind: "other_org" as const, userName: "sam", hostName: "C", planTier: "business", firstSeenAt: "2026-10-05T00:00:00.000Z", lastSeenAt: "2026-10-06T00:00:00.000Z" },
		{ tool: "codex", kind: "company" as const, userName: "kim", hostName: "D", planTier: "business", firstSeenAt: "2026-10-05T00:00:00.000Z", lastSeenAt: "2026-10-06T00:00:00.000Z" },
	];

	it("counts personal and other-organisation accounts per tool, people and machines, without names", () => {
		const signals = accountSignals(rows);
		expect(signals).toEqual([
			{ tool: "claude-code", kind: "personal", readings: 2, people: 1, machines: 2, plans: ["claude_max", "claude_pro"], first: "2026-09-20T00:00:00.000Z", last: "2026-10-12T00:00:00.000Z" },
			{ tool: "cursor", kind: "other_org", readings: 1, people: 1, machines: 1, plans: ["business"], first: "2026-10-05T00:00:00.000Z", last: "2026-10-06T00:00:00.000Z" },
		]);
		expect(JSON.stringify(signals)).not.toMatch(/jo|sam/i);
		expect(summariseAccounts(rows)).toMatchObject({ total: 4, company: 1, personal: 2, otherOrg: 1, riskPeople: 2, riskMachines: 3 });
	});

	it("carries masked identifiers only, and no names of people or computers", () => {
		expect(maskedOnly("sam@acme.example")).toBe("s•••@acme.example");
		expect(maskedOnly("j•••@gmail.com")).toBe("j•••@gmail.com");
		expect(maskedOnly("jodev")).toBe("j•••");
		const full = rows.map((r, i) => ({
			...r,
			id: `r${i}`,
			authMode: "account",
			vendorOrgId: "",
			vendorOrgName: "",
			reason: "x",
			identifierKind: "email",
			identifier: i === 3 ? "kim@acme.example" : "j•••@gmail.com",
			revealable: false,
			identifierStored: "masked",
			accountRef: "abcd1234",
			listSpend: 0,
			responses: 0,
		}));
		const evidence = accountsEvidence(full);
		const text = JSON.stringify(evidence) + accountsCsv(evidence);
		expect(text).not.toContain("kim@acme.example");
		expect(text).not.toMatch(/"(jo|sam|kim)"|JO-MBP|"A"|"D"/);
		expect(accountsCsv(evidence).split("\n")[0]).toBe("tool,plan_tier,kind,reason,identifier_masked,account_ref,first_seen,last_seen");
	});

	it("registers the alert kind", () => {
		expect(alertKinds().find((k) => k.kind === "ai_accounts.personal_in_use")).toMatchObject({ source: "event", defaultSeverity: "warning" });
	});
});
