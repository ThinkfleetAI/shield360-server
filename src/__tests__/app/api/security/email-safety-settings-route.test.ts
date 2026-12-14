/**
 * @jest-environment node
 *
 * SHIELD: email safety — the settings route and its parser: reading needs
 * organisation.read, changing needs collector.manage from the organization
 * role; the caller's own organization only; malformed JSON, unknown fields,
 * wrong types and things that are not domains or OAuth client ids are 400
 * before anything is written; the audit record says which opt-ins that send
 * anything out were turned on or off.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
const DEFAULTS = { aiAssist: true, linkExpansion: false, domainAgeLookups: true, storeDetails: false, protectedDomains: [] as string[], approvedOauthAppIds: [] as string[], quarantineAllowed: false, storeBodies: false, blockedSenderDomains: [] as string[] };
const mockStore: Record<string, typeof DEFAULTS> = {};
const mockSave = jest.fn(async (org: string, _user: string, s: typeof DEFAULTS) => (mockStore[org] = s));
jest.mock("@/lib/security/email-safety/service", () => ({
	getSettings: async (org: string) => mockStore[org] ?? { ...DEFAULTS },
	saveSettings: (org: string, user: string, s: typeof DEFAULTS) => mockSave(org, user, s),
}));

import * as Route from "@/app/api/security/email-safety/settings/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { cleanDomain, parseEmailSafetySettings, turnedOn } from "@/lib/security/email-safety/settings";

const as = (permissions: string[] | null, organisationPermissions?: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(
		permissions ? { kind: "user", userId: "u_1", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...(organisationPermissions ? { organisationPermissions: new Set(organisationPermissions) } : {}) } : null
	);
const URL = "http://localhost/api/security/email-safety/settings";
const put = (body: unknown, raw?: string) => new Request(URL, { method: "PUT", body: raw ?? JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(mockStore)) delete mockStore[k];
});

describe("parseEmailSafetySettings", () => {
	it("keeps what is left out and cleans domains", () => {
		const out = parseEmailSafetySettings({ linkExpansion: true, protectedDomains: ["https://Partner.Example/login", "*.vendor.example", "partner.example"] }, DEFAULTS);
		expect(out).toEqual({ ok: true, settings: { ...DEFAULTS, linkExpansion: true, protectedDomains: ["partner.example", "vendor.example"] } });
	});
	it.each([
		[null, "body"],
		[[], "body"],
		[{ surprise: true }, "surprise"],
		[{ storeDetails: "yes" }, "storeDetails"],
		[{ protectedDomains: "example.com" }, "protectedDomains"],
		[{ protectedDomains: ["not a domain"] }, "protectedDomains"],
		[{ protectedDomains: Array.from({ length: 201 }, (_, i) => `d${i}.example`) }, "protectedDomains"],
		[{ approvedOauthAppIds: ["ok-id", "bad id!"] }, "approvedOauthAppIds"],
	])("refuses %j, naming %s", (body, field) => {
		expect(parseEmailSafetySettings(body, DEFAULTS)).toEqual({ ok: false, field });
	});
	it("names the opt-ins a save turned on", () => {
		expect(turnedOn(DEFAULTS, { ...DEFAULTS, linkExpansion: true, storeDetails: true, aiAssist: false })).toEqual(["linkExpansion", "storeDetails"]);
		expect(cleanDomain("localhost")).toBeNull();
	});
});

describe("GET", () => {
	it("needs organisation.read and says whether the caller may change the settings", async () => {
		as(null);
		expect((await Route.GET(new Request(URL))).status).toBe(401);
		as(["metrics.read"]);
		expect((await Route.GET(new Request(URL))).status).toBe(403);
		as(["organisation.read"]);
		const res = await Route.GET(new Request(URL));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ settings: DEFAULTS, canManage: false });
		as(["organisation.read", "collector.manage"]);
		expect(await (await Route.GET(new Request(URL))).json()).toMatchObject({ canManage: true });
	});
});

describe("PUT", () => {
	it("needs collector.manage from the organization role", async () => {
		as(["organisation.read"]);
		expect((await Route.PUT(put({ linkExpansion: true }))).status).toBe(403);
		// A project role cannot change an organization's settings.
		as(["organisation.read", "collector.manage"], ["organisation.read"]);
		expect((await Route.PUT(put({ linkExpansion: true }))).status).toBe(403);
		expect(mockSave).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and bad fields with 400, before writing", async () => {
		as(["organisation.read", "collector.manage"]);
		expect((await Route.PUT(put(null, "{"))).status).toBe(400);
		const res = await Route.PUT(put({ protectedDomains: ["nope"] }));
		expect(res.status).toBe(400);
		expect(await res.json()).toMatchObject({ field: "protectedDomains" });
		expect(mockSave).not.toHaveBeenCalled();
		expect(mockAudit).not.toHaveBeenCalled();
	});

	it("saves for the caller's organization and audits which opt-ins changed", async () => {
		as(["organisation.read", "collector.manage"]);
		const res = await Route.PUT(put({ linkExpansion: true, storeDetails: true, aiAssist: false }));
		expect(res.status).toBe(200);
		expect(mockSave).toHaveBeenCalledWith("org_a", "u_1", { ...DEFAULTS, linkExpansion: true, storeDetails: true, aiAssist: false });
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "email_safety.settings.update", targetType: "email_safety_settings", targetId: "org_a", metadata: expect.objectContaining({ turnedOn: "linkExpansion,storeDetails", turnedOff: "aiAssist" }) })
		);
	});
});
