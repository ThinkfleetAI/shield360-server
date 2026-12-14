/**
 * @jest-environment node
 *
 * SHIELD: AI account identity — the classification rules, masking, the keyed
 * hash and what of an identifier is kept under each setting.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));

import { classifyAccount, emptyCompanyFacts, isPersonalPlanTier, isRiskKind, type AccountReading, type CompanyFacts } from "@/lib/platform/ai-accounts/classify";
import { accountHash, collectorIdentifierHash, maskEmail, maskLogin, normaliseEmail, storedIdentifier } from "@/lib/platform/ai-accounts/email";
import { companyDomains, copilotLogins, loadCompanyFacts } from "@/lib/platform/ai-accounts/facts";
import { changedSettings, DEFAULT_AI_ACCOUNT_SETTINGS, parseAiAccountSettings, settingsFromRow } from "@/lib/platform/ai-accounts/settings";

const ORG = "5b1f0c2e-7a4d-4e8b-9c1a-3d2e4f5a6b70";

const facts = (patch: Partial<CompanyFacts> = {}): CompanyFacts => ({
	...emptyCompanyFacts(),
	anthropicOrgIds: new Set([ORG]),
	chatgptWorkspaceIds: new Set(["ws-acme"]),
	cursorTeamIds: new Set(["4242"]),
	emailDomains: new Set(["acme.example"]),
	...patch,
});

const reading = (patch: Partial<AccountReading>): AccountReading => ({
	tool: "claude-code",
	authMode: "account",
	plan: "",
	orgId: "",
	emailDomain: "",
	login: "",
	keyHintHashes: [],
	...patch,
});

describe("classifyAccount", () => {
	it.each([
		["claude-code", "claude_max"],
		["claude-code", "claude_pro"],
		["codex", "free"],
		["codex", "plus"],
		["codex", "pro"],
		["cursor", "free"],
		["cursor", "pro"],
	])("%s on %s is personal, even with a company email and an approved organization", (tool, plan) => {
		const r = classifyAccount(reading({ tool, plan, emailDomain: "acme.example", orgId: ORG }), facts());
		expect(r).toEqual({ kind: "personal", reason: "personal_plan" });
		expect(isRiskKind(r.kind)).toBe(true);
	});

	it("a Team or Enterprise plan is the company's only through an approved id or a company domain", () => {
		expect(classifyAccount(reading({ plan: "claude_team", orgId: ORG.toUpperCase() }), facts())).toEqual({ kind: "company", reason: "approved_org" });
		expect(classifyAccount(reading({ tool: "codex", plan: "business", orgId: "ws-acme" }), facts())).toEqual({ kind: "company", reason: "approved_org" });
		expect(classifyAccount(reading({ tool: "cursor", plan: "enterprise", orgId: "4242" }), facts())).toEqual({ kind: "company", reason: "approved_org" });
		expect(classifyAccount(reading({ plan: "claude_enterprise", emailDomain: "acme.example" }), facts())).toEqual({ kind: "company", reason: "company_domain" });
	});

	it("a Team or Enterprise plan anywhere else is another organization's", () => {
		expect(classifyAccount(reading({ plan: "claude_team", orgId: "other-org", emailDomain: "agency.example" }), facts())).toEqual({ kind: "other_org", reason: "other_org" });
		expect(classifyAccount(reading({ tool: "codex", plan: "enterprise", orgId: "ws-client" }), facts())).toEqual({ kind: "other_org", reason: "other_org" });
		// An id approved for one vendor does not approve another vendor's account.
		expect(classifyAccount(reading({ tool: "cursor", plan: "business", orgId: "ws-acme" }), facts()).kind).toBe("other_org");
	});

	it("an unstated plan is unknown unless the organization or domain is the company's", () => {
		expect(classifyAccount(reading({ plan: "" }), facts())).toEqual({ kind: "unknown", reason: "not_enough" });
		expect(classifyAccount(reading({ plan: "", orgId: ORG }), facts()).kind).toBe("company");
		expect(classifyAccount(reading({ plan: "", malformed: true, orgId: ORG }), facts())).toEqual({ kind: "unknown", reason: "unreadable" });
	});

	it("Copilot without its login (capture off) is judged by the hashed seats", () => {
		const hashed = facts({ copilotSeats: new Set(["jodev"]), copilotSeatHashes: new Set(["a".repeat(32)]) });
		expect(classifyAccount(reading({ tool: "copilot", loginHash: "a".repeat(32) }), hashed).kind).toBe("company");
		expect(classifyAccount(reading({ tool: "copilot", loginHash: "b".repeat(32) }), hashed).kind).toBe("personal");
		expect(classifyAccount(reading({ tool: "copilot", loginHash: "b".repeat(32) }), facts({ copilotSeats: new Set(["jodev"]) })).kind).toBe("unknown");
	});

	it.each(["prolite", "go", "free", "plus", "pro"])("ChatGPT %s is personal", (plan) => {
		expect(classifyAccount(reading({ tool: "codex", plan, orgId: "ws-acme", emailDomain: "acme.example" }), facts()).kind).toBe("personal");
	});

	it.each(["team", "business", "edu", "enterprise"])("ChatGPT %s is an organization tier", (plan) => {
		expect(classifyAccount(reading({ tool: "codex", plan, orgId: "ws-acme" }), facts()).kind).toBe("company");
		expect(classifyAccount(reading({ tool: "codex", plan, orgId: "ws-other" }), facts()).kind).toBe("other_org");
	});

	it("Copilot is judged by the company's seats, and only when there is a seat list", () => {
		expect(classifyAccount(reading({ tool: "copilot", login: "jodev" }), facts())).toEqual({ kind: "unknown", reason: "not_enough" });
		const seats = facts({ copilotSeats: new Set(["jodev"]) });
		expect(classifyAccount(reading({ tool: "copilot", login: "jodev" }), seats)).toEqual({ kind: "company", reason: "company_seat" });
		expect(classifyAccount(reading({ tool: "copilot", login: "someone" }), seats)).toEqual({ kind: "personal", reason: "no_company_seat" });
	});

	it("an API key is the company's when its fingerprint is a company key, personal when the company lists keys and not this one", () => {
		const keyed = facts({ companyKeyHashes: new Set(["aaaaaaaaaaaaaaaa"]) });
		expect(classifyAccount(reading({ tool: "codex", authMode: "api_key", keyHintHashes: ["aaaaaaaaaaaaaaaa"] }), keyed).kind).toBe("company");
		expect(classifyAccount(reading({ tool: "codex", authMode: "api_key", keyHintHashes: ["bbbbbbbbbbbbbbbb"] }), keyed)).toEqual({ kind: "personal", reason: "unlisted_key" });
		expect(classifyAccount(reading({ tool: "codex", authMode: "api_key", keyHintHashes: ["bbbbbbbbbbbbbbbb"] }), facts()).kind).toBe("unknown");
		expect(classifyAccount(reading({ tool: "codex", authMode: "api_key" }), keyed).kind).toBe("unknown");
	});

	it("knows personal plan tiers without the tool, for the Shadow AI filter", () => {
		expect(isPersonalPlanTier("claude_max")).toBe(true);
		expect(isPersonalPlanTier("plus")).toBe(true);
		expect(isPersonalPlanTier("business")).toBe(false);
		expect(isPersonalPlanTier("")).toBe(false);
	});
});

describe("masking and the keyed hash", () => {
	it("masks an email to its first character and domain, and a login to its first character", () => {
		expect(maskEmail("Jo.Home@Gmail.com")).toBe("j•••@gmail.com");
		expect(maskEmail("not-an-email")).toBe("");
		expect(maskLogin("JoDev")).toBe("j•••");
		expect(normaliseEmail(" A@B.Example ")).toBe("a@b.example");
	});

	it("hashes under the organization's key: stable per organization, different across organizations, nothing without a key", () => {
		const a = accountHash("org-key-a", "email", "jo@gmail.com");
		expect(a).toMatch(/^[0-9a-f]{32}$/);
		expect(accountHash("org-key-a", "email", "jo@gmail.com")).toBe(a);
		expect(accountHash("org-key-b", "email", "jo@gmail.com")).not.toBe(a);
		expect(accountHash("org-key-a", "login", "jo@gmail.com")).not.toBe(a);
		expect(accountHash("", "email", "jo@gmail.com")).toBe("");
		expect(a).not.toContain("jo");
	});

	const on = { captureEmails: true, storePersonalEmails: false };

	it("keeps a company email in full and a personal one masked with its hash, by default", () => {
		const company = storedIdentifier({ email: "sam@acme.example", login: "" }, true, on, "k");
		expect(company).toMatchObject({ kind: "email", stored: "full", full: "sam@acme.example", domain: "acme.example" });
		const personal = storedIdentifier({ email: "jo@gmail.com", login: "" }, false, on, "k");
		expect(personal).toMatchObject({ stored: "masked", full: "", masked: "j•••@gmail.com" });
		expect(personal.hash).toBe(accountHash("k", "email", "jo@gmail.com"));
	});

	it("keeps a personal email in full only when an administrator opts in", () => {
		expect(storedIdentifier({ email: "jo@gmail.com", login: "" }, false, { captureEmails: true, storePersonalEmails: true }, "k")).toMatchObject({ stored: "full", full: "jo@gmail.com" });
	});

	it("keeps only the hash, of any email, with capture off", () => {
		for (const company of [true, false]) {
			const s = storedIdentifier({ email: "jo@acme.example", login: "" }, company, { captureEmails: false, storePersonalEmails: true }, "k");
			expect(s).toMatchObject({ stored: "hash", full: "", masked: "" });
			expect(s.hash).not.toBe("");
		}
		expect(storedIdentifier({ email: "jo@acme.example", login: "" }, true, { captureEmails: false, storePersonalEmails: false }, "").stored).toBe("none");
	});

	it("treats a GitHub login like an email", () => {
		expect(storedIdentifier({ email: "", login: "JoDev" }, false, on, "k")).toMatchObject({ kind: "login", stored: "masked", masked: "j•••", domain: "" });
		expect(storedIdentifier({ email: "", login: "" }, false, on, "k").stored).toBe("none");
	});
});

describe("settings", () => {
	it("reads no row as the defaults: capture on, personal emails masked", () => {
		expect(settingsFromRow(null)).toEqual({ ...DEFAULT_AI_ACCOUNT_SETTINGS, anthropicOrgIds: [], chatgptWorkspaceIds: [], cursorTeamIds: [], emailDomains: [] });
		expect(DEFAULT_AI_ACCOUNT_SETTINGS).toMatchObject({ captureEmails: true, storePersonalEmails: false });
	});

	it("normalizes and de-duplicates identifiers, and names the field it refuses", () => {
		const ok = parseAiAccountSettings({ anthropicOrgIds: [ORG.toUpperCase(), ORG], emailDomains: ["@Acme.Example", ""] });
		expect(ok).toEqual({ ok: true, settings: expect.objectContaining({ anthropicOrgIds: [ORG], emailDomains: ["acme.example"] }) });
		expect(parseAiAccountSettings({ anthropicOrgIds: ["not-a-uuid"] })).toEqual({ ok: false, field: "anthropicOrgIds" });
		expect(parseAiAccountSettings({ cursorTeamIds: ["12a"] })).toEqual({ ok: false, field: "cursorTeamIds" });
		expect(parseAiAccountSettings({ emailDomains: ["gmail"] })).toEqual({ ok: false, field: "emailDomains" });
		expect(parseAiAccountSettings({ chatgptWorkspaceIds: "ws" })).toEqual({ ok: false, field: "chatgptWorkspaceIds" });
		expect(parseAiAccountSettings({ captureEmails: 1 })).toEqual({ ok: false, field: "captureEmails" });
		expect(parseAiAccountSettings([])).toEqual({ ok: false, field: "settings" });
		expect(parseAiAccountSettings({ cursorTeamIds: Array.from({ length: 201 }, (_, i) => String(i)) })).toEqual({ ok: false, field: "cursorTeamIds" });
	});

	it("reports which settings changed, by name", () => {
		const before = settingsFromRow(null);
		expect(changedSettings(before, { ...before, captureEmails: false, cursorTeamIds: ["1"] })).toEqual(["captureEmails", "cursorTeamIds"]);
	});
});

describe("company facts", () => {
	it("uses the listed domains, else the members' non-public ones", () => {
		const s = settingsFromRow(null);
		expect(Array.from(companyDomains({ ...s, emailDomains: ["acme.example"] }, ["x@other.example"]))).toEqual(["acme.example"]);
		expect(Array.from(companyDomains(s, ["a@acme.example", "b@gmail.com", "c@demo.shield360.invalid", "bad"]))).toEqual(["acme.example"]);
	});

	it("reads a Copilot seat list with no logins as no list", () => {
		expect(copilotLogins(["jo@acme.example"])).toBeNull();
		expect(Array.from(copilotLogins(["JoDev", "sam@acme.example"])!)).toEqual(["jodev"]);
	});

	it("builds the facts from the settings, the seats and the company keys", async () => {
		const s = { ...settingsFromRow(null), anthropicOrgIds: [ORG.toUpperCase()] };
		const f = await loadCompanyFacts("cfg_a", "org_a", s, {
			copilotSeats: async () => ["jodev"],
			companyKeyHashes: async () => [],
			memberEmails: async () => ["admin@acme.example"],
			fingerprintKey: async () => "env-key",
		});
		expect(f.anthropicOrgIds.has(ORG)).toBe(true);
		expect(f.copilotSeats?.has("jodev")).toBe(true);
		// Seat logins hashed as a collector hashes a login when emails are not captured.
		expect(f.copilotSeatHashes?.has(collectorIdentifierHash("env-key", "login", "jodev"))).toBe(true);
		expect(f.companyKeyHashes).toBeNull();
		expect(f.emailDomains.has("acme.example")).toBe(true);
	});
});
