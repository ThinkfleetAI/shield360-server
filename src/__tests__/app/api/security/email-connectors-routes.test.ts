/**
 * @jest-environment node
 *
 * SHIELD: email connectors — the routes' security boundaries:
 *   - connect, mode, disconnect, sync, consent callback and the threat and
 *     campaign actions need collector.manage from the organization role
 *     (reading the connectors needs organisation.read); an auditor-style
 *     reader is refused changes;
 *   - malformed JSON and bad fields are 400 before anything runs;
 *   - quarantine without the organization's opt-in is 403;
 *   - Graph's validation token is echoed as text/plain and nothing else
 *     happens; a body that is not a notification batch is 400;
 *   - the Pub/Sub push is 401 without a valid token, 503 unconfigured, 400
 *     for a body that is not a Gmail notification;
 *   - the cron route answers to the cron secret alone.
 */
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/platform/response-rules/http", () => ({
	...jest.requireActual("@/lib/platform/response-rules/http"),
	responseCaller: jest.fn(async () => [null, { env: { databaseConfigId: "db_a", organisationId: "org_a" }, userId: "u_1", organisationId: "org_a", callerAddress: null }]),
}));
const mockConnect = jest.fn();
const mockMode = jest.fn();
jest.mock("@/lib/security/email-safety/connectors/connect", () => ({
	...jest.requireActual("@/lib/security/email-safety/connectors/connect"),
	connect: (...a: unknown[]) => mockConnect(...a),
	changeMode: (...a: unknown[]) => mockMode(...a),
	finishConsent: jest.fn(async () => "connected"),
	connectorOffer: () => ({ available: { microsoftShared: true, googleShared: true, googlePush: true }, google: { clientId: "1", readScopes: [], writeScopes: [] }, microsoft: { readPermissions: [], writePermissions: [] } }),
}));
jest.mock("@/lib/security/email-safety/connectors/store", () => ({
	...jest.requireActual("@/lib/security/email-safety/connectors/store"),
	connectorsOf: jest.fn(async () => []),
	connectorById: jest.fn(async () => null),
}));
const mockActThreat = jest.fn();
const mockActCampaign = jest.fn();
jest.mock("@/lib/security/email-safety/connectors/actions", () => ({ actOnThreat: (...a: unknown[]) => mockActThreat(...a), actOnCampaign: (...a: unknown[]) => mockActCampaign(...a) }));
const mockGraph = jest.fn(async () => ({ accepted: 1, rejected: 0 }));
const mockGmail = jest.fn(async () => true);
jest.mock("@/lib/security/email-safety/connectors/webhooks", () => ({ ...jest.requireActual("@/lib/security/email-safety/connectors/webhooks"), handleGraphNotifications: (...a: unknown[]) => mockGraph(...(a as [])), handleGmailPush: (...a: unknown[]) => mockGmail(...(a as [])) }));
const mockVerify = jest.fn();
jest.mock("@/lib/security/email-safety/connectors/pubsub-auth", () => ({ ...jest.requireActual("@/lib/security/email-safety/connectors/pubsub-auth"), verifyPushToken: (...a: unknown[]) => mockVerify(...a) }));
const mockSync = jest.fn(async () => ({ connectors: 0, skipped: 0, summaries: [] }));
jest.mock("@/lib/security/email-safety/connectors/sync", () => ({ runConnectorSync: () => mockSync(), syncConnector: jest.fn(), disconnectConnector: jest.fn() }));
jest.mock("@/lib/security/email-safety/service", () => ({ getSettings: async () => ({ quarantineAllowed: false }) }));

import * as Connectors from "@/app/api/security/email-safety/connectors/route";
import * as One from "@/app/api/security/email-safety/connectors/[id]/route";
import * as Sync from "@/app/api/security/email-safety/connectors/[id]/sync/route";
import * as Callback from "@/app/api/security/email-safety/connectors/microsoft/callback/route";
import * as Notifications from "@/app/api/security/email-connectors/microsoft/notifications/route";
import * as Push from "@/app/api/security/email-connectors/google/push/route";
import * as Cron from "@/app/api/security/email-connectors/cron/route";
import * as ThreatActions from "@/app/api/security/email-threats/[id]/actions/route";
import * as CampaignActions from "@/app/api/security/email-threats/campaigns/[key]/actions/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { PushAuthError } from "@/lib/security/email-safety/connectors/pubsub-auth";

const as = (organisationPermissions: string[] | null) =>
	(currentPrincipal as jest.Mock).mockResolvedValue(
		organisationPermissions ? { kind: "user", userId: "u_1", organisationId: "org_a", roleKey: "custom", permissions: new Set(organisationPermissions), organisationPermissions: new Set(organisationPermissions) } : null
	);
const req = (method: string, path: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, { method, ...(body !== undefined || raw !== undefined ? { body: raw ?? JSON.stringify(body) } : {}), headers: { "content-type": "application/json", ...headers } });
const ctx = (params: Record<string, string>) => ({ params: Promise.resolve(params) }) as never;
const MANAGER = ["organisation.read", "collector.manage", "policies.read"];
const READER = ["organisation.read", "policies.read"];
const ENV = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...ENV, NEXTAUTH_URL: "https://app.shield360.test" };
	as(MANAGER);
});
afterAll(() => {
	process.env = ENV;
});

describe("connectors (console)", () => {
	it("lists for a reader, without a credential in sight, and says the reader cannot manage", async () => {
		as(READER);
		const res = await Connectors.GET(req("GET", "/api/security/email-safety/connectors"));
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ connectors: [], canManage: false, quarantineAllowed: false });
	});

	it("refuses to connect without collector.manage", async () => {
		as(READER);
		const res = await Connectors.POST(req("POST", "/api/security/email-safety/connectors", { provider: "microsoft" }));
		expect(res.status).toBe(403);
		expect(mockConnect).not.toHaveBeenCalled();
	});

	it("400s malformed JSON and bad fields before anything runs", async () => {
		expect((await Connectors.POST(req("POST", "/api/security/email-safety/connectors", undefined, "{nope"))).status).toBe(400);
		const bad = await Connectors.POST(req("POST", "/api/security/email-safety/connectors", { provider: "microsoft", own: { tenantId: "x" } }));
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("tenantId");
		expect(mockConnect).not.toHaveBeenCalled();
	});

	it("403s quarantine without the opt-in, and audits a connect without its secret", async () => {
		mockConnect.mockResolvedValueOnce({ ok: false, refusal: "quarantine_not_allowed" });
		expect((await Connectors.POST(req("POST", "/api/security/email-safety/connectors", { provider: "microsoft", mode: "quarantine" }))).status).toBe(403);
		mockConnect.mockResolvedValueOnce({ ok: true, consentUrl: null, connector: { id: "c1", provider: "microsoft", mode: "monitor", credentials: "own" } });
		const own = { tenantId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", clientId: "99999999-8888-7777-6666-555555555555", clientSecret: "super-secret-value" };
		const res = await Connectors.POST(req("POST", "/api/security/email-safety/connectors", { provider: "microsoft", own }));
		expect(res.status).toBe(201);
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("super-secret-value");
		expect(mockConnect.mock.calls[1][0]).toEqual({ organisationId: "org_a", userId: "u_1", databaseConfigId: "db_a" });
	});

	it("mode, disconnect and sync need collector.manage and a valid id", async () => {
		as(READER);
		expect((await One.PATCH(req("PATCH", "/x", { mode: "tag" }), ctx({ id: "c1" }))).status).toBe(403);
		expect((await One.DELETE(req("DELETE", "/x"), ctx({ id: "c1" }))).status).toBe(403);
		expect((await Sync.POST(req("POST", "/x"), ctx({ id: "c1" }))).status).toBe(403);
		as(MANAGER);
		expect((await One.PATCH(req("PATCH", "/x", { mode: "nuke" }), ctx({ id: "c1" }))).status).toBe(400);
		expect((await One.PATCH(req("PATCH", "/x", { mode: "tag" }), ctx({ id: "../x" }))).status).toBe(400);
		mockMode.mockResolvedValueOnce({ ok: false, refusal: "not_found" });
		expect((await One.PATCH(req("PATCH", "/x", { mode: "tag" }), ctx({ id: "c1" }))).status).toBe(404);
		expect((await One.DELETE(req("DELETE", "/x"), ctx({ id: "c1" }))).status).toBe(404);
		expect((await Sync.POST(req("POST", "/x"), ctx({ id: "c1" }))).status).toBe(404);
	});

	it("the consent callback needs collector.manage and redirects to settings with the result", async () => {
		as(READER);
		expect((await Callback.GET(req("GET", "/api/security/email-safety/connectors/microsoft/callback?state=x"))).status).toBe(403);
		as(MANAGER);
		const res = await Callback.GET(req("GET", "/api/security/email-safety/connectors/microsoft/callback?state=read.x&tenant=t&admin_consent=True"));
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("https://app.shield360.test/settings/email-safety?connector=connected");
	});
});

describe("actions on kept emails and campaigns", () => {
	it("need collector.manage", async () => {
		as(READER);
		expect((await ThreatActions.POST(req("POST", "/x", { action: "quarantine" }), ctx({ id: "t1" }))).status).toBe(403);
		expect((await CampaignActions.POST(req("POST", "/x", { action: "quarantine" }), ctx({ key: "abcdef123456" }))).status).toBe(403);
		expect(mockActThreat).not.toHaveBeenCalled();
	});

	it("400 bad input, 403 a quarantine without opt-in, and audit what was done", async () => {
		expect((await ThreatActions.POST(req("POST", "/x", { action: "delete" }), ctx({ id: "t1" }))).status).toBe(400);
		expect((await ThreatActions.POST(req("POST", "/x", undefined, "{"), ctx({ id: "t1" }))).status).toBe(400);
		expect((await CampaignActions.POST(req("POST", "/x", { action: "quarantine" }), ctx({ key: "NOT-HEX" }))).status).toBe(400);
		mockActThreat.mockResolvedValueOnce({ ok: false, refusal: "quarantine_not_allowed" });
		expect((await ThreatActions.POST(req("POST", "/x", { action: "quarantine" }), ctx({ id: "t1" }))).status).toBe(403);
		mockActThreat.mockResolvedValueOnce({ ok: true, status: "released", connectorAction: "released" });
		expect((await ThreatActions.POST(req("POST", "/x", { action: "release" }), ctx({ id: "t1" }))).status).toBe(200);
		expect(mockActThreat.mock.calls[1][0]).toEqual({ organisationId: "org_a", databaseConfigId: "db_a", userId: "u_1" });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "email_safety.threat.release", targetId: "t1" }));
		mockActCampaign.mockResolvedValueOnce({ ok: true, done: 1, failed: 0, skipped: 0, domains: ["evil.top"] });
		expect((await CampaignActions.POST(req("POST", "/x", { action: "block_domain" }), ctx({ key: "abcdef123456" }))).status).toBe(200);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "email_safety.campaign.block_domain", metadata: expect.objectContaining({ domains: "evil.top" }) }));
	});
});

describe("Microsoft Graph notifications", () => {
	const path = "/api/security/email-connectors/microsoft/notifications";
	it("echoes the validation token as text/plain and does nothing else", async () => {
		const res = await Notifications.POST(req("POST", `${path}?validationToken=${encodeURIComponent("Validation: <b>x</b>")}`, undefined, ""));
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
		expect(res.headers.get("x-content-type-options")).toBe("nosniff");
		expect(await res.text()).toBe("Validation: <b>x</b>");
		expect(mockGraph).not.toHaveBeenCalled();
	});

	it("400s malformed JSON and bodies that are not a batch; 202 otherwise", async () => {
		expect((await Notifications.POST(req("POST", path, undefined, "{"))).status).toBe(400);
		expect((await Notifications.POST(req("POST", path, { value: "x" }))).status).toBe(400);
		expect((await Notifications.POST(req("POST", path, { value: [1] }))).status).toBe(400);
		expect(mockGraph).not.toHaveBeenCalled();
		expect((await Notifications.POST(req("POST", path, { value: [{ subscriptionId: "s", clientState: "c" }] }))).status).toBe(202);
	});
});

describe("Gmail Pub/Sub push", () => {
	const path = "/api/security/email-connectors/google/push";
	const body = { message: { data: Buffer.from(JSON.stringify({ emailAddress: "carol@acme.com", historyId: 5 })).toString("base64") } };
	it("503s when push is not configured here", async () => {
		expect((await Push.POST(req("POST", path, body))).status).toBe(503);
	});

	it("401s without a valid token, before reading the body", async () => {
		process.env.SHIELD360_GOOGLE_MAIL_PUSH_SERVICE_ACCOUNT = "push@p.iam.gserviceaccount.com";
		mockVerify.mockRejectedValueOnce(new PushAuthError("missing token"));
		expect((await Push.POST(req("POST", path, body))).status).toBe(401);
		expect(mockGmail).not.toHaveBeenCalled();
		expect(mockVerify.mock.calls[0][1]).toEqual({ audience: "https://app.shield360.test/api/security/email-connectors/google/push", serviceAccountEmail: "push@p.iam.gserviceaccount.com" });
	});

	it("400s a body that is not a Gmail notification, 204 otherwise", async () => {
		process.env.SHIELD360_GOOGLE_MAIL_PUSH_SERVICE_ACCOUNT = "push@p.iam.gserviceaccount.com";
		mockVerify.mockResolvedValue(undefined);
		expect((await Push.POST(req("POST", path, undefined, "{"))).status).toBe(400);
		expect((await Push.POST(req("POST", path, { message: {} }))).status).toBe(400);
		expect((await Push.POST(req("POST", path, body, undefined, { authorization: "Bearer a.b.c" }))).status).toBe(204);
		expect(mockGmail).toHaveBeenCalledWith({ emailAddress: "carol@acme.com", historyId: "5" });
	});
});

describe("cron", () => {
	it("answers only to the cron secret", async () => {
		process.env.CRON_JOB_SECRET = "cron-secret";
		expect((await Cron.POST(req("POST", "/api/security/email-connectors/cron"))).status).toBe(401);
		expect((await Cron.POST(req("POST", "/api/security/email-connectors/cron", undefined, undefined, { "x-cron-job": "wrong" }))).status).toBe(401);
		expect(mockSync).not.toHaveBeenCalled();
		expect((await Cron.POST(req("POST", "/api/security/email-connectors/cron", undefined, undefined, { "x-cron-job": "cron-secret" }))).status).toBe(200);
		expect(mockSync).toHaveBeenCalledTimes(1);
	});
});
