/**
 * @jest-environment node
 *
 * SHIELD: email safety screen routes (app/api/security/email-threats and
 * /email-threats/[id]).
 *
 *   - Each needs policies.read; a malformed filter or id is a 400 before
 *     anything is read.
 *   - Only the session's environment is read: another environment's email is
 *     a 404 and never counts in the list.
 *   - Filters narrow the list and its counts; campaigns group by campaign.
 *   - People are pseudonyms; the subject and sender are shown only with
 *     ?reveal=1 to a viewer allowed to see addresses, and the reveal is audited.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["emailThreat", "securityCase", "user", "edgeSettings"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	}
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_a" } } })[where.id as string] ?? null,
	};
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
let granted: string[] = ["*"];
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: (permission: string, handler: (r: Request, c: unknown) => Promise<Response>) => async (r: Request, c: unknown) =>
		granted.includes("*") || granted.includes(permission) ? handler(r, c) : Response.json({ err: "forbidden" }, { status: 403 }),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: async () => ({ kind: "user", userId: "user_a", organisationId: "org_a", permissions: granted, auditor: false }),
	allows: (grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted),
}));
jest.mock("@/lib/security/threat-intel/store", () => ({ loadIndicators: async () => [] }));
jest.mock("@/utils/crypto", () => ({ decryptValue: (v: string) => (v === "sealed" ? JSON.stringify({ subject: "Invoice overdue", sender: "billing@evil.example" }) : "x") }));
const audits: any[] = [];
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: async (e: unknown) => void audits.push(e) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/security/email-threats/route";
import * as Detail from "@/app/api/security/email-threats/[id]/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";

const session = requireCollectorSession as jest.Mock;
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const base = { organisationId: "org_a", databaseConfigId: "db_a", score: 60, tactic: null, aiConfidence: null, status: "open", caseId: null, sealedDetails: null, senderDomainHash: "d".repeat(32), messageKey: null, reporterUserId: null, statusByUserId: null };

async function seed() {
	const a = await mockDb.emailThreat.create({
		data: { ...base, source: "addin_check", verdict: "likely_social_engineering", headline: "A link goes to login-micros0ft.example.", reasons: [{ code: "link_lookalike", severity: "critical", text: "login-micros0ft.example is a lookalike of microsoft.com.", action: "dont_click" }], indicators: { hosts: ["login-micros0ft.example"], hashes: [], lookalikeOf: ["microsoft.com"] }, senderHash: "a1".repeat(16), recipientHash: "b1".repeat(16), campaignKey: "c1".repeat(16), sealedDetails: "sealed", createdAt: new Date(Date.now() - 3_600_000) },
	});
	const b = await mockDb.emailThreat.create({
		data: { ...base, source: "addin_report", verdict: "suspicious", headline: "Reported.", reasons: [], indicators: { hosts: ["login-micros0ft.example"], hashes: [], lookalikeOf: [] }, senderHash: "a2".repeat(16), recipientHash: "b2".repeat(16), campaignKey: "c1".repeat(16), status: "reported", createdAt: new Date(Date.now() - 7_200_000) },
	});
	const other = await mockDb.emailThreat.create({
		data: { ...base, databaseConfigId: "db_b", source: "addin_check", verdict: "suspicious", headline: "Other env.", reasons: [], indicators: { hosts: [], hashes: [], lookalikeOf: [] }, senderHash: "a3".repeat(16), recipientHash: "b3".repeat(16), campaignKey: null, createdAt: new Date() },
	});
	return { a, b, other };
}

beforeEach(() => {
	resetDb();
	audits.length = 0;
	granted = ["*"];
	session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_a" }]);
});

describe("GET /api/security/email-threats", () => {
	it("needs policies.read", async () => {
		granted = ["dashboard.read"];
		expect((await List.GET(get("/api/security/email-threats"))).status).toBe(403);
	});

	it("refuses a malformed filter", async () => {
		for (const q of ["days=3", "verdict=evil", "status=x", "source=x", "campaign=ZZZ", "host=a b"]) {
			const res = await List.GET(get(`/api/security/email-threats?${q}`));
			expect(res.status).toBe(400);
		}
	});

	it("lists the session's environment only, with campaigns and pseudonyms", async () => {
		await seed();
		const body = await (await List.GET(get("/api/security/email-threats?days=7"))).json();
		expect(body.threats.map((t: any) => t.headline).sort()).toEqual(["A link goes to login-micros0ft.example.", "Reported."]);
		expect(body.summary).toMatchObject({ total: 2, reported: 1, detected: 1, likely: 1, campaigns: 1 });
		expect(body.campaigns[0]).toMatchObject({ emails: 2, recipients: 2, verdict: "likely_social_engineering", label: "login-micros0ft.example" });
		expect(body.threats[0].sender).toHaveLength(6);
		expect(JSON.stringify(body)).not.toContain("a1".repeat(16));
		expect(JSON.stringify(body)).not.toContain("sealed");
	});

	it("filters by verdict, source, campaign and host", async () => {
		await seed();
		const by = async (q: string) => (await (await List.GET(get(`/api/security/email-threats?${q}`))).json()).threats.length;
		expect(await by("verdict=suspicious")).toBe(1);
		expect(await by("source=addin_report")).toBe(1);
		expect(await by(`campaign=${"c1".repeat(6)}`)).toBe(2);
		expect(await by("host=login-micros0ft.example")).toBe(2);
		expect(await by(`sender=${"a1".repeat(3)}`)).toBe(1);
	});
});

describe("GET /api/security/email-threats/[id]", () => {
	it("refuses a malformed id and another environment's email", async () => {
		const { other } = await seed();
		expect((await Detail.GET(get("/api/security/email-threats/x"), ctx("bad id!"))).status).toBe(400);
		expect((await Detail.GET(get(`/api/security/email-threats/${other.id}`), ctx(other.id))).status).toBe(404);
	});

	it("opens one email down to its raw record, masked", async () => {
		const { a } = await seed();
		const body = await (await Detail.GET(get(`/api/security/email-threats/${a.id}`), ctx(a.id))).json();
		expect(body.reasons[0].code).toBe("link_lookalike");
		expect(body.links[0]).toMatchObject({ host: "login-micros0ft.example", lookalikeOf: "microsoft.com" });
		expect(body.campaign).toMatchObject({ emails: 2, recipients: 2 });
		expect(body.details).toEqual({ state: "hidden" });
		expect(body.raw).toMatchObject({ id: a.id, sender: "a1a1a1", subjectAndSenderKept: true });
		expect(JSON.stringify(body)).not.toContain("billing@evil.example");
		expect(audits).toHaveLength(0);
	});

	it("shows the subject and sender only to a viewer allowed to see addresses, and audits it", async () => {
		const { a } = await seed();
		granted = ["policies.read"];
		const denied = await (await Detail.GET(get(`/api/security/email-threats/${a.id}?reveal=1`), ctx(a.id))).json();
		expect(denied.details).toEqual({ state: "hidden" });
		expect(denied.canReveal).toBe(false);
		granted = ["*"];
		const shown = await (await Detail.GET(get(`/api/security/email-threats/${a.id}?reveal=1`), ctx(a.id))).json();
		expect(shown.details).toEqual({ state: "shown", subject: "Invoice overdue", sender: "billing@evil.example" });
		expect(audits).toEqual([expect.objectContaining({ action: "email_safety.threat.reveal", targetId: a.id })]);
		expect(JSON.stringify(audits)).not.toContain("billing@evil.example");
	});
});
