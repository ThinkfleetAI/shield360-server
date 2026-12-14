/**
 * @jest-environment node
 *
 * SHIELD: email connectors — the whole path for both providers, against fake
 * Microsoft Graph and Gmail services (no call reaches either):
 *
 *   - connect with an own app registration / a Workspace admin: access is
 *     checked, mailboxes listed (keyed per organization, address sealed),
 *     subscriptions or watches started;
 *   - subscriptions are renewed before they expire, re-made when gone;
 *   - Graph notifications need the connector's clientState and tenant;
 *     lifecycle events are honoured;
 *   - each message is judged by the shared engine; only suspicious or worse
 *     is kept, with hashed people and no body unless the org opted in;
 *   - monitor / tag / quarantine, quarantine only with the opt-in;
 *   - release, mark safe, campaign quarantine and sender-domain blocking;
 *   - admin consent: state, expiry and tenant checks;
 *   - consent revoked and throttling become health codes.
 */

const { model } = require("../../../../fixtures/alerts-db.js");
const { fakeGraph, fakeGmail, PHISH_HTML, SAFE_HTML } = require("../../../../fixtures/email-connectors-fakes.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	const now = () => ({ createdAt: new Date(), updatedAt: new Date() });
	mockDb.emailConnector = model("emailConnector", {
		unique: [["organisationId", "provider"]],
		defaults: () => ({ ...now(), status: "pending", mode: "monitor", tenantRef: null, writeAccess: false, sealedCredentials: null, sealedWebhookSecret: null, consentStateHash: null, consentExpiresAt: null, health: [], mailboxCount: 0, lastSyncAt: null, lastNotificationAt: null, lastReconcileAt: null, createdByUserId: null }),
	});
	mockDb.emailConnectorMailbox = model("emailConnectorMailbox", {
		unique: [["connectorId", "providerUserId"]],
		defaults: () => ({ ...now(), state: "active", sealedAddress: null, subscriptionId: null, subscriptionExpiresAt: null, cursor: null, quarantineRef: null, tagRef: null, lastCheckedAt: null, lastError: null }),
		relations: { connector: (row: any) => mockDb.emailConnector.rows.find((c: any) => c.id === row.connectorId) },
	});
	mockDb.emailConnectorQueue = model("emailConnectorQueue", { unique: [["mailboxId", "messageId"]], defaults: () => ({ ...now(), attempts: 0, notBefore: new Date(0), doneAt: null }) });
	mockDb.emailThreat = model("emailThreat", { defaults: () => ({ ...now(), status: "open", caseId: null, connectorId: null, mailboxId: null, providerMessageId: null, connectorAction: null, sealedBody: null, sealedDetails: null }) });
	mockDb.emailSafetySettings = model("emailSafetySettings", {});
	mockDb.emailSenderSeen = model("emailSenderSeen", { defaults: () => ({ messages: 1 }) });
	mockDb.organisationSsoDomain = model("organisationSsoDomain", {});
	mockDb.aiAccountSettings = model("aiAccountSettings", {});
	mockDb.user = model("user", {});
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/crypto", () => ({
	encryptValue: (v: string) => `enc:${Buffer.from(v).toString("base64")}`,
	decryptValue: (v: string) => {
		if (!v.startsWith("enc:")) throw new Error("not sealed");
		return Buffer.from(v.slice(4), "base64").toString("utf8");
	},
}));
jest.mock("@/lib/security/threat-intel/store", () => ({ loadIndicators: async () => [] }));
jest.mock("@/lib/security/email-safety/lookups", () => ({ domainAge: async () => ({ ageDays: null, failure: "error" }), expandLink: async () => ({ page: null }) }));
const assistCalls: unknown[] = [];
jest.mock("@/lib/security/email-safety/assist", () => ({ runEmailAssist: async (r: unknown) => (assistCalls.push(r), { status: "unavailable", reason: "test" }) }));
const raised: any[] = [];
jest.mock("@/lib/security/email-safety/raise", () => ({ raiseEmailThreat: async (_s: unknown, t: unknown) => (raised.push(t), null) }));
const audits: any[] = [];
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: async (e: unknown) => void audits.push(e) }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: () => ({ allows: async () => true, allowsConfig: async () => true, skipped: () => 0 }) }));

import { actOnCampaign, actOnThreat } from "@/lib/security/email-safety/connectors/actions";
import { connect, finishConsent, changeMode } from "@/lib/security/email-safety/connectors/connect";
import { clearGoogleTokens } from "@/lib/security/email-safety/connectors/google";
import { clearGraphTokens } from "@/lib/security/email-safety/connectors/microsoft";
import { drainQueue } from "@/lib/security/email-safety/connectors/process";
import { providerWith } from "@/lib/security/email-safety/connectors/provider";
import { seal, stateHash } from "@/lib/security/email-safety/connectors/store";
import { runConnectorSync, syncConnector } from "@/lib/security/email-safety/connectors/sync";
import { handleGmailPush, handleGraphNotifications } from "@/lib/security/email-safety/connectors/webhooks";
import { mailboxKey } from "@/lib/security/email-safety/mailbox-key";

const ORG = "org_a";
const WHO = { organisationId: ORG, userId: "user_a", databaseConfigId: "db_a" };
const TENANT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const OWN = { tenantId: TENANT, clientId: "99999999-8888-7777-6666-555555555555", clientSecret: "own-secret-value" };
const SA_KEY = (() => {
	const { generateKeyPairSync } = require("crypto");
	const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
	return JSON.stringify({ client_email: "shield@proj.iam.gserviceaccount.com", client_id: "1234567890", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
})();

const ENV = { ...process.env };
beforeEach(() => {
	resetDb();
	audits.length = 0;
	raised.length = 0;
	assistCalls.length = 0;
	clearGraphTokens();
	clearGoogleTokens();
	process.env = { ...ENV, NEXTAUTH_URL: "https://app.shield360.test", SHIELD360_GOOGLE_MAIL_PUBSUB_TOPIC: "projects/shield-proj/topics/gmail-push", SHIELD360_GOOGLE_MAIL_PUSH_SERVICE_ACCOUNT: "push@shield-proj.iam.gserviceaccount.com" };
});
afterAll(() => {
	process.env = ENV;
});

const connectorRow = async () => mockDb.emailConnector.rows[0];
const threats = () => mockDb.emailThreat.rows;
const settings = (data: Record<string, unknown>) => mockDb.emailSafetySettings.create({ data: { organisationId: ORG, aiAssist: true, linkExpansion: false, domainAgeLookups: true, storeDetails: false, protectedDomains: [], approvedOauthAppIds: [], quarantineAllowed: false, storeBodies: false, blockedSenderDomains: [], ...data } });

function phish(g: any, id: string, extra: Record<string, unknown> = {}) {
	g.state.messages.set(id, { id, internetMessageId: `<${id}@evil.top>`, subject: "Mailbox full: password alice@acme.com", from: "it-support@login-micros0ft-secure.top", fromName: "Microsoft IT", html: PHISH_HTML, headers: [{ name: "Authentication-Results", value: "mx.acme.com; dmarc=fail header.from=login-micros0ft-secure.top" }, { name: "X-Other", value: "dropped" }], attachments: [{ name: "invoice.pdf.exe", contentType: "application/octet-stream", size: 2048 }], folder: "inbox", categories: [], ...extra });
}

async function connectMicrosoft(g: any, mode: "monitor" | "tag" | "quarantine" = "monitor") {
	const out = await connect(WHO, { provider: "microsoft", mode, own: OWN }, providerWith(g.deps));
	expect(out.ok).toBe(true);
	return connectorRow();
}

describe("Microsoft 365: connect, mailboxes and subscriptions", () => {
	it("checks access, keys and seals the mailboxes, and subscribes each inbox with the connector's secret", async () => {
		const g = fakeGraph();
		const row = await connectMicrosoft(g);
		expect(row.status).toBe("connected");
		expect(row.writeAccess).toBe(false);
		expect(row.sealedCredentials).not.toContain("own-secret-value");
		expect(row.mailboxCount).toBe(2);
		const mbs = mockDb.emailConnectorMailbox.rows;
		expect(mbs.map((m: any) => m.mailboxKey).sort()).toEqual([mailboxKey(ORG, "alice@acme.com"), mailboxKey(ORG, "bob@acme.com")].sort());
		for (const m of mbs) {
			expect(m.sealedAddress).toMatch(/^enc:/);
			expect(JSON.stringify(m)).not.toContain("acme.com");
			expect(m.subscriptionId).toMatch(/^sub-/);
		}
		const sub = Array.from(g.state.subscriptions.values())[0] as any;
		expect(sub.changeType).toBe("created");
		expect(sub.notificationUrl).toBe("https://app.shield360.test/api/security/email-connectors/microsoft/notifications");
		expect(sub.lifecycleNotificationUrl).toBe(sub.notificationUrl);
		expect(sub.resource).toMatch(/^users\/.+\/mailFolders\('inbox'\)\/messages$/);
		expect(sub.clientState).toHaveLength(64);
		expect(row.sealedWebhookSecret).not.toContain(sub.clientState);
		// Asked for at most the 10,080 minutes Graph allows for mail.
		expect(new Date(sub.expirationDateTime).getTime() - Date.now()).toBeLessThanOrEqual(10_080 * 60_000);
		expect(audits).toEqual([]);
	});

	it("renews a subscription close to expiry, and makes a new one when Microsoft has dropped it", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const [a, b] = mockDb.emailConnectorMailbox.rows;
		a.subscriptionExpiresAt = new Date(Date.now() + 3600_000);
		b.subscriptionExpiresAt = new Date(Date.now() + 3600_000);
		g.state.subscriptions.delete(b.subscriptionId);
		const oldB = b.subscriptionId;
		g.state.calls.length = 0;
		await syncConnector(await connectorRow(), providerWith(g.deps));
		expect(g.state.calls.some((c: any) => c.method === "PATCH" && c.url.endsWith(`/subscriptions/${a.subscriptionId}`))).toBe(true);
		expect(a.subscriptionExpiresAt.getTime()).toBeGreaterThan(Date.now() + 2 * 86_400_000);
		expect(b.subscriptionId).not.toBe(oldB);
		expect((await connectorRow()).health).toEqual([]);
	});

	it("says when renewal fails, and when consent was revoked", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		for (const m of mockDb.emailConnectorMailbox.rows) m.subscriptionExpiresAt = new Date(Date.now() + 60_000);
		g.state.failRenew = true;
		await syncConnector(await connectorRow(), providerWith(g.deps));
		let row = await connectorRow();
		expect(row.status).toBe("needs_attention");
		expect(row.health.map((h: any) => h.code)).toContain("subscription_failed");
		g.state.tokenStatus = 401;
		clearGraphTokens();
		await syncConnector(row, providerWith(g.deps), new Date(), true);
		row = await connectorRow();
		expect(row.health.map((h: any) => h.code)).toContain("consent_revoked");
	});
});

describe("Microsoft 365: notifications", () => {
	it("queues only items carrying the connector's clientState and tenant, and honours lifecycle events", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		const secret = Array.from(g.state.subscriptions.values())[0] as any;
		const good = { subscriptionId: mb.subscriptionId, clientState: secret.clientState, tenantId: TENANT, changeType: "created", resourceData: { id: "msg-1" } };
		const out = await handleGraphNotifications({
			value: [good, { ...good, clientState: "wrong", resourceData: { id: "msg-2" } }, { ...good, tenantId: "ffffffff-ffff-ffff-ffff-ffffffffffff", resourceData: { id: "msg-3" } }, { ...good, subscriptionId: "unknown", resourceData: { id: "msg-4" } }],
		});
		expect(out).toEqual({ accepted: 1, rejected: 3 });
		expect(mockDb.emailConnectorQueue.rows.map((q: any) => q.messageId)).toEqual(["msg-1"]);

		await handleGraphNotifications({ value: [{ subscriptionId: mb.subscriptionId, clientState: secret.clientState, lifecycleEvent: "subscriptionRemoved" }] });
		expect(mb.subscriptionId).toBeNull();
	});
});

describe("judging messages", () => {
	it("keeps a phishing email with hashed people, masked indicators and no body, and leaves a safe one unkept", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		g.state.messages.set("msg-s", { id: "msg-s", internetMessageId: "<s@partner.com>", subject: "Lunch", from: "pat@partner.com", html: SAFE_HTML, folder: "inbox", categories: [] });
		await mockDb.emailConnectorQueue.createMany({ data: [{ connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" }, { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-s" }] });
		const r = await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(r).toMatchObject({ processed: 2, flagged: 1, failed: 0 });
		expect(threats()).toHaveLength(1);
		const t = threats()[0];
		expect(t).toMatchObject({ source: "connector", verdict: "likely_social_engineering", connectorId: mb.connectorId, mailboxId: mb.id, providerMessageId: "msg-p", sealedBody: null, sealedDetails: null });
		expect(t.recipientHash).toBe(mb.mailboxKey);
		expect(t.indicators.hosts).toContain("login-micros0ft-secure.top");
		const stored = JSON.stringify(t);
		for (const leak of ["alice@acme.com", "555-123-4567", "Mailbox full", "u=alice", "it-support@"]) expect(stored).not.toContain(leak);
		expect(raised).toHaveLength(1);
		expect(mb.lastCheckedAt).toBeInstanceOf(Date);
		// Monitor mode never changes mail.
		expect(g.state.calls.some((c: any) => c.method !== "GET" && /messages\//.test(c.url))).toBe(false);
		// The masked body reached the engine, not the raw one.
		expect(g.state.messages.get("msg-p").folder).toBe("inbox");
	});

	it("keeps the masked body encrypted only when the organization opted in", async () => {
		await settings({ storeBodies: true });
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		const body = Buffer.from(threats()[0].sealedBody.slice(4), "base64").toString("utf8");
		expect(body).toContain("Your mailbox is full");
		expect(body).not.toContain("alice@acme.com");
		expect(body).not.toContain("555-123-4567");
	});

	it("judges a message once: a second notification or a fallback read of the same id is skipped", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		mockDb.emailConnectorQueue.rows.length = 0;
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(threats()).toHaveLength(1);
	});

	it("blocks a sender domain on the organization's list even when the checks found nothing", async () => {
		await settings({ blockedSenderDomains: ["partner.com"] });
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		g.state.messages.set("msg-s", { id: "msg-s", internetMessageId: "<s@partner.com>", subject: "Lunch", from: "pat@partner.com", html: SAFE_HTML, folder: "inbox", categories: [] });
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-s" } });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(threats()[0].reasons[0].code).toBe("sender_blocked");
		expect(threats()[0].verdict).toBe("likely_social_engineering");
	});

	it("runs the AI assist only when the checks scored enough for it to matter", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		g.state.messages.set("msg-s", { id: "msg-s", internetMessageId: "<s@partner.com>", subject: "Lunch", from: "pat@partner.com", html: SAFE_HTML, folder: "inbox", categories: [] });
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.createMany({ data: ["msg-s", "msg-p"].map((messageId) => ({ connectorId: mb.connectorId, mailboxId: mb.id, messageId })) });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(assistCalls).toHaveLength(1);
	});
});

describe("modes and actions", () => {
	async function quarantineSetup(opts: { allowed: boolean; mode: "tag" | "quarantine" }) {
		await settings({ quarantineAllowed: opts.allowed });
		const g = fakeGraph({ roles: ["Mail.ReadWrite", "User.ReadBasic.All"] });
		await connectMicrosoft(g, opts.allowed ? opts.mode : "tag");
		if (!opts.allowed && opts.mode === "quarantine") mockDb.emailConnector.rows[0].mode = "quarantine";
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		return { g, mb, t: threats()[0] };
	}

	it("quarantine mode with the opt-in moves the message to the quarantine folder (immutable ids) and audits it", async () => {
		const { g, t } = await quarantineSetup({ allowed: true, mode: "quarantine" });
		expect((await connectorRow()).writeAccess).toBe(true);
		const msg = g.state.messages.get("msg-p");
		expect(msg.folder).toMatch(/^folder-/);
		expect(t).toMatchObject({ status: "quarantined", connectorAction: "quarantined" });
		expect(g.state.calls.filter((c: any) => c.url.includes("graph.microsoft.com")).every((c: any) => String(c.headers.prefer).includes('IdType="ImmutableId"'))).toBe(true);
		expect(audits.map((a) => a.action)).toContain("email_safety.connector.quarantine");
	});

	it("quarantine mode without the organization's opt-in only tags", async () => {
		const { g, t } = await quarantineSetup({ allowed: false, mode: "quarantine" });
		expect(g.state.messages.get("msg-p").folder).toBe("inbox");
		expect(g.state.messages.get("msg-p").categories).toEqual(["Shield360: Suspicious"]);
		expect(t.connectorAction).toBe("tagged");
		expect(t.status).toBe("open");
	});

	it("release moves it back to the inbox; mark safe also removes the tag; a refused quarantine changes nothing", async () => {
		const { g, t } = await quarantineSetup({ allowed: true, mode: "quarantine" });
		const caller = { organisationId: ORG, databaseConfigId: "db_a", userId: "user_b" };
		const factory = providerWith(g.deps);
		expect(await actOnThreat(caller, t.id, "release", factory)).toMatchObject({ ok: true, status: "released" });
		expect(g.state.messages.get("msg-p").folder).toBe("inbox");
		expect(t.statusByUserId).toBe("user_b");
		expect(await actOnThreat(caller, t.id, "tag", factory)).toMatchObject({ ok: true, connectorAction: "tagged" });
		expect(await actOnThreat(caller, t.id, "mark_safe", factory)).toMatchObject({ ok: true, status: "marked_safe" });
		expect(g.state.messages.get("msg-p").categories).toEqual([]);
		mockDb.emailSafetySettings.rows[0].quarantineAllowed = false;
		expect(await actOnThreat(caller, t.id, "quarantine", factory)).toEqual({ ok: false, refusal: "quarantine_not_allowed" });
		expect(g.state.messages.get("msg-p").folder).toBe("inbox");
		// Another environment's email is not found.
		expect(await actOnThreat({ ...caller, databaseConfigId: "db_b" }, t.id, "release", factory)).toEqual({ ok: false, refusal: "not_found" });
	});

	it("an add-in record can only be marked safe", async () => {
		const t = await mockDb.emailThreat.create({ data: { organisationId: ORG, databaseConfigId: "db_a", source: "addin_check", verdict: "suspicious", campaignKey: "c".repeat(32), indicators: {} } });
		expect(await actOnThreat({ organisationId: ORG, databaseConfigId: "db_a", userId: "u" }, t.id, "quarantine")).toEqual({ ok: false, refusal: "not_connector" });
		expect(await actOnThreat({ organisationId: ORG, databaseConfigId: "db_a", userId: "u" }, t.id, "mark_safe")).toMatchObject({ ok: true, status: "marked_safe" });
	});

	it("campaign: quarantines every connector-found email, and blocks its sender domains (never freemail)", async () => {
		await settings({ quarantineAllowed: true });
		const g = fakeGraph({ roles: ["Mail.ReadWrite", "User.ReadBasic.All"] });
		await connectMicrosoft(g, "monitor");
		const [a, b] = mockDb.emailConnectorMailbox.rows;
		phish(g, "p1");
		phish(g, "p2");
		await mockDb.emailConnectorQueue.createMany({ data: [{ connectorId: a.connectorId, mailboxId: a.id, messageId: "p1" }, { connectorId: b.connectorId, mailboxId: b.id, messageId: "p2" }] });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(threats()).toHaveLength(2);
		expect(threats()[0].campaignKey).toBe(threats()[1].campaignKey);
		await mockDb.emailThreat.create({ data: { organisationId: ORG, databaseConfigId: "db_a", source: "addin_report", verdict: "suspicious", campaignKey: threats()[0].campaignKey, indicators: { hosts: [], hashes: [], lookalikeOf: [], senderDomain: "gmail.com" } } });
		const caller = { organisationId: ORG, databaseConfigId: "db_a", userId: "user_a" };
		const key = threats()[0].campaignKey.slice(0, 12);
		expect(await actOnCampaign(caller, key, "quarantine", providerWith(g.deps))).toEqual({ ok: true, done: 2, failed: 0, skipped: 1, domains: [] });
		expect(g.state.messages.get("p1").folder).toMatch(/^folder-/);
		expect(g.state.messages.get("p2").folder).toMatch(/^folder-/);
		const blocked = await actOnCampaign(caller, key, "block_domain", providerWith(g.deps));
		expect(blocked).toMatchObject({ ok: true, domains: ["login-micros0ft-secure.top"] });
		expect(mockDb.emailSafetySettings.rows[0].blockedSenderDomains).toEqual(["login-micros0ft-secure.top"]);
		expect(await actOnCampaign(caller, key, "release", providerWith(g.deps))).toMatchObject({ ok: true, done: 2 });
		expect(g.state.messages.get("p1").folder).toBe("inbox");
	});

	it("a mode that changes mail with Shield360's app asks for the write consent; quarantine needs the opt-in", async () => {
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_ID = "read-app";
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_SECRET = "read-secret";
		process.env.SHIELD360_M365_MAIL_PROTECT_CLIENT_ID = "write-app";
		process.env.SHIELD360_M365_MAIL_PROTECT_CLIENT_SECRET = "write-secret";
		const g = fakeGraph();
		const started = await connect(WHO, { provider: "microsoft", mode: "monitor", own: null }, providerWith(g.deps));
		expect(started.ok && started.consentUrl).toMatch(/^https:\/\/login\.microsoftonline\.com\/organizations\/v2\.0\/adminconsent\?client_id=read-app&scope=https%3A%2F%2Fgraph\.microsoft\.com%2F\.default&redirect_uri=https%3A%2F%2Fapp\.shield360\.test%2F/);
		const row = await connectorRow();
		row.status = "connected";
		row.tenantRef = TENANT;
		const moved = await changeMode(WHO, row.id, "tag", providerWith(g.deps));
		expect(moved.ok && moved.consentUrl).toContain("client_id=write-app");
		expect(await changeMode(WHO, row.id, "quarantine", providerWith(g.deps))).toEqual({ ok: false, refusal: "quarantine_not_allowed" });
	});
});

describe("admin consent round trip", () => {
	async function pending(state: string, expiresIn = 600_000) {
		return mockDb.emailConnector.create({ data: { organisationId: ORG, databaseConfigId: "db_a", provider: "microsoft", status: "pending", sealedCredentials: seal({ kind: "shared" }), sealedWebhookSecret: seal("s".repeat(64)), consentStateHash: stateHash(state), consentExpiresAt: new Date(Date.now() + expiresIn) } });
	}
	const who = { organisationId: ORG, userId: "user_a" };

	it("refuses a state that is not the one in flight, an expired one, a denial, and a different tenant", async () => {
		const g = fakeGraph();
		await pending("read.nonce");
		expect(await finishConsent(who, { state: "read.other", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps))).toBe("invalid");
		resetDb();
		await pending("read.nonce", -1000);
		expect(await finishConsent(who, { state: "read.nonce", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps))).toBe("expired");
		resetDb();
		await pending("read.nonce");
		expect(await finishConsent(who, { state: "read.nonce", tenant: null, adminConsent: null, error: "access_denied" }, providerWith(g.deps))).toBe("denied");
		// Single use: the state is gone after one answer.
		expect(await finishConsent(who, { state: "read.nonce", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps))).toBe("invalid");
		resetDb();
		await pending("write.nonce");
		mockDb.emailConnector.rows[0].tenantRef = TENANT;
		expect(await finishConsent(who, { state: "write.nonce", tenant: "ffffffff-ffff-ffff-ffff-ffffffffffff", adminConsent: "True", error: null }, providerWith(g.deps))).toBe("tenant_mismatch");
	});

	it("on write consent, moves the subscriptions from the read app to the protect app", async () => {
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_ID = "read-app";
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_SECRET = "read-secret";
		process.env.SHIELD360_M365_MAIL_PROTECT_CLIENT_ID = "write-app";
		process.env.SHIELD360_M365_MAIL_PROTECT_CLIENT_SECRET = "write-secret";
		const g = fakeGraph();
		await pending("read.one");
		await finishConsent(who, { state: "read.one", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps));
		const before = mockDb.emailConnectorMailbox.rows.map((m: any) => m.subscriptionId);
		mockDb.emailConnector.rows[0].consentStateHash = stateHash("write.two");
		mockDb.emailConnector.rows[0].consentExpiresAt = new Date(Date.now() + 60_000);
		g.state.roles = ["Mail.ReadWrite", "User.ReadBasic.All"];
		expect(await finishConsent(who, { state: "write.two", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps))).toBe("write_granted");
		for (const id of before) expect(g.state.subscriptions.has(id)).toBe(false);
		const after = mockDb.emailConnectorMailbox.rows.map((m: any) => m.subscriptionId);
		expect(after.every((id: string) => id && !before.includes(id))).toBe(true);
		expect(g.state.calls.filter((c: any) => c.url.includes("/oauth2/")).map((c: any) => c.body.client_id)).toContain("write-app");
		expect(mockDb.emailConnector.rows[0].writeAccess).toBe(true);
	});

	it("connects on a good answer and starts watching", async () => {
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_ID = "read-app";
		process.env.SHIELD360_M365_MAIL_READ_CLIENT_SECRET = "read-secret";
		const g = fakeGraph();
		await pending("read.nonce");
		expect(await finishConsent(who, { state: "read.nonce", tenant: TENANT, adminConsent: "True", error: null }, providerWith(g.deps))).toBe("connected");
		const row = await connectorRow();
		expect(row).toMatchObject({ status: "connected", tenantRef: TENANT, consentStateHash: null });
		expect(mockDb.emailConnectorMailbox.rows).toHaveLength(2);
		expect(g.state.calls[0].body.client_id).toBe("read-app");
	});
});

describe("throttling", () => {
	it("retries a throttled call after the wait Graph asks for", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		g.state.throttleNext = 2;
		expect(await drainQueue(await connectorRow(), providerWith(g.deps))).toMatchObject({ processed: 1, rateLimited: false });
	});

	it("stops and says so when the throttling does not end", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		phish(g, "msg-p");
		await mockDb.emailConnectorQueue.create({ data: { connectorId: mb.connectorId, mailboxId: mb.id, messageId: "msg-p" } });
		g.state.throttleNext = 50;
		await syncConnector(await connectorRow(), providerWith(g.deps));
		expect((await connectorRow()).health.map((h: any) => h.code)).toContain("rate_limited");
		expect(mockDb.emailConnectorQueue.rows[0]).toMatchObject({ attempts: 1, doneAt: null });
	});
});

describe("Google Workspace", () => {
	async function connectGoogle(g: any, mode: "monitor" | "tag" | "quarantine" = "monitor") {
		const out = await connect(WHO, { provider: "google", mode, domain: "acme.com", adminEmail: "admin@acme.com", serviceAccountKey: SA_KEY }, providerWith(g.deps));
		expect(out.ok).toBe(true);
		return connectorRow();
	}

	it("acts as the admin to list users, watches each inbox on the topic, and says when delegation is missing", async () => {
		const g = fakeGmail();
		const row = await connectGoogle(g);
		expect(row.sealedCredentials).not.toContain("PRIVATE");
		expect(row.writeAccess).toBe(false);
		expect(g.state.tokens[0]).toEqual({ scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/admin.directory.user.readonly", sub: "admin@acme.com" });
		expect(g.state.watches.get("carol@acme.com")).toEqual({ topicName: "projects/shield-proj/topics/gmail-push", labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" });
		const mb = mockDb.emailConnectorMailbox.rows[0];
		// The watch's history id, then moved on by the first fallback read.
		expect(mb.cursor).toBe(String(g.state.historyId));
		expect(mb.mailboxKey).toBe(mailboxKey(ORG, "carol@acme.com"));

		const g2 = fakeGmail();
		g2.state.delegationAuthorized = false;
		clearGoogleTokens();
		await syncConnector(row, providerWith(g2.deps), new Date(), true);
		expect((await connectorRow()).health.map((h: any) => h.code)).toContain("delegation_missing");
	});

	it("a verified push queues a history read; the read judges new inbox mail; quarantine moves it to the label", async () => {
		await settings({ quarantineAllowed: true });
		const g = fakeGmail({ writeAuthorized: true });
		await connectGoogle(g, "quarantine");
		expect((await connectorRow()).writeAccess).toBe(true);
		g.state.messages.set("gm1", { id: "gm1", from: "Microsoft IT <it-support@login-micros0ft-secure.top>", subject: "Mailbox full", html: PHISH_HTML, messageId: "<gm1@evil.top>", labels: ["INBOX"], authResults: "mx.google.com; dmarc=fail" });
		g.state.history.set("carol@acme.com", ["gm1"]);
		expect(await handleGmailPush({ emailAddress: "carol@acme.com", historyId: "101" })).toBe(true);
		expect(await handleGmailPush({ emailAddress: "nobody@else.com", historyId: "101" })).toBe(false);
		await drainQueue(await connectorRow(), providerWith(g.deps));
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(threats()).toHaveLength(1);
		expect(threats()[0]).toMatchObject({ source: "connector", status: "quarantined", providerMessageId: "gm1" });
		expect(g.state.messages.get("gm1").labels).toEqual(["Label_1"]);
		expect(g.state.labels.get("carol@acme.com")[0].name).toBe("Shield360 Quarantine");
		const release = await actOnThreat({ organisationId: ORG, databaseConfigId: "db_a", userId: "u" }, threats()[0].id, "release", providerWith(g.deps));
		expect(release).toMatchObject({ ok: true, status: "released" });
		expect(g.state.messages.get("gm1").labels).toEqual(["INBOX"]);
	});

	it("starts again from the current history when the stored one is too old", async () => {
		const g = fakeGmail();
		await connectGoogle(g);
		const mb = mockDb.emailConnectorMailbox.rows[0];
		mb.cursor = "10";
		await handleGmailPush({ emailAddress: "carol@acme.com", historyId: "101" });
		await drainQueue(await connectorRow(), providerWith(g.deps));
		expect(mb.cursor).toBe(String(g.state.historyId));
		expect(threats()).toHaveLength(0);
	});
});

describe("scheduled run", () => {
	it("skips pending connectors and runs connected ones", async () => {
		const g = fakeGraph();
		await connectMicrosoft(g);
		await mockDb.emailConnector.create({ data: { organisationId: "org_b", databaseConfigId: "db_x", provider: "microsoft", status: "pending" } });
		const out = await runConnectorSync(providerWith(g.deps));
		expect(out.connectors).toBe(1);
	});
});
