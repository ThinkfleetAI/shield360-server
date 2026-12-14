/**
 * @jest-environment node
 */

// SHIELD: usage reporting — the install's daily report and offline statement,
// end to end against the portal's routes.
//
// The install (lib/usage/reporting.ts) posts through a fetch that calls the
// portal route handler directly, so both halves run for real on one
// in-memory database: trust on first use (the first key is pinned, a report
// without the key then verifies against it, a different key is refused), a
// tampered report is refused, unknown and archived deployments are refused,
// one row per deployment and month (a repeat changes nothing, a newer count
// replaces), opt-out sends nothing, failures back off, the payload carries
// no identities, the offline statement round-trips through the portal
// upload (same verification, only the customer's own installs), and the
// super admin view flags true-up and stale installs.

import { createPortalDb, portalRequest, seedCustomer, seedEntitlement, seedPortalUser } from "../../../../../test-support/portal";

jest.mock("bcrypt-ts", () => jest.requireActual("../../../../../node_modules/bcrypt-ts/dist/node.cjs"));
const fake = createPortalDb();
type Row = Record<string, any>;
const snapshots: Row[] = [];
const senders: Row[] = [];
const simple = (rows: Row[]) => ({
	findUnique: async ({ where }: Row) => rows.find((r) => r.id === where.id) ?? null,
	findMany: async ({ where }: Row = {}) => rows.filter((r) => Object.entries(where || {}).every(([k, v]) => (v && typeof v === "object" && "in" in (v as Row) ? (v as Row).in.includes(r[k]) : r[k] === v))),
	create: async ({ data }: Row) => {
		if (rows.some((r) => r.id === data.id)) throw Object.assign(new Error("unique"), { code: "P2002" });
		const row = { keyPinnedAt: null, lastAttemptAt: null, lastSentAt: null, lastSentMonth: null, lastFinalMonth: null, lastError: null, failures: 0, nextAttemptAt: null, createdAt: new Date(), ...data };
		rows.push(row);
		return row;
	},
	update: async ({ where, data }: Row) => {
		const row = rows.find((r) => r.id === where.id);
		if (!row) throw new Error("not found");
		Object.assign(row, data);
		return row;
	},
});
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { ...fake.client, usageSnapshot: simple(snapshots), usageReportSender: simple(senders) };
	},
}));
const mockAudit = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...args: unknown[]) => mockAudit(...args),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin" })),
	outcomeOf: (status: number) => (status < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
let mockDeploymentId = "s360d_AAAAAAAAAAAAAAAAAAAA";
jest.mock("@/lib/licensing/store", () => ({ deploymentIdOf: jest.fn(async () => mockDeploymentId) }));

import * as Receive from "@/app/api/portal/usage/route";
import * as Statements from "@/app/api/portal/usage/statements/route";
import * as Reports from "@/app/api/portal/usage/reports/route";
import * as AdminUsage from "@/app/api/admin/portal/usage/route";
import * as AdminKey from "@/app/api/admin/portal/usage/keys/[id]/route";
import { createPortalSession } from "@/lib/portal/session";
import { MemoryLimiter, setLimiter } from "@/lib/ratelimit/limiter";
import { getCurrentUser } from "@/lib/session";
import { buildUsageStatement, ensureInstallKey, runUsageReporting } from "@/lib/usage/reporting";
import { generateInstallKeyPair, signUsageToken } from "@/lib/usage/report-signing";
import { REPORT_FIELDS } from "@/lib/usage/reporting-shared";
import { CRON_JOB_ROUTES, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";

const saved = { ...process.env };
const DEPLOYMENT_A = "s360d_AAAAAAAAAAAAAAAAAAAA";
const LICENSE = { required: true, state: "valid" as const, license: { licenseId: "lic_acme_1" } as any };
const INSTALL_ENV = { SHIELD360_DEPLOYMENT: "self-hosted", SHIELD360_USAGE_REPORT_URL: "https://portal.shield360.test/api/portal/usage", npm_package_version: "2.4.1" };
const NOW = new Date("2026-11-10T08:00:00.000Z");
const ctx = (params: Record<string, string>): any => ({ params });

let A: { customer: Row; cookie: string };
let B: { customer: Row; cookie: string };
let sent: { url: string; body: any }[];

/** The install's fetch: straight into the portal's route handler. */
const portalFetch = async (url: string, init: RequestInit) => {
	sent.push({ url, body: JSON.parse(String(init.body)) });
	return Receive.POST(portalRequest(new URL(url).pathname, { rawBody: String(init.body), headers: { "x-forwarded-for": "203.0.113.5" } }));
};
/** Moves the portal's clock (Date only) too, so both halves agree on "now". */
const at = (date: Date) => {
	jest.setSystemTime(date);
	return date;
};
const report = (overrides: { now?: Date; env?: Record<string, string>; fetchImpl?: any } = {}) =>
	runUsageReporting({ now: at(overrides.now ?? NOW), env: { ...INSTALL_ENV, ...(overrides.env || {}) }, fetchImpl: overrides.fetchImpl ?? portalFetch, licenseStatus: LICENSE });

function snapshot(month: string, counts: { people: number; apps: number; final?: boolean; computedAt?: string }) {
	const id = `deployment:${month}`;
	const existing = snapshots.findIndex((r) => r.id === id);
	if (existing >= 0) snapshots.splice(existing, 1);
	snapshots.push({ id, organisationId: null, month, monitoredPeople: counts.people, productionApps: counts.apps, appCalls: BigInt(1000), final: counts.final ?? false, computedAt: new Date(counts.computedAt ?? "2026-11-10T00:41:00.000Z") });
}

function register(customerId: string, deploymentId: string, overrides: Row = {}) {
	const row = { id: `dep_${customerId}_${fake.tables.portalDeployment.length + 1}`, customerId, deploymentId, name: "Production", environment: "production", registeredByUserId: "pu1", archivedAt: null, createdAt: new Date("2026-09-01T00:00:00Z"), updatedAt: new Date(), ...overrides };
	fake.tables.portalDeployment.push(row);
	return row;
}

beforeEach(async () => {
	// Only Date is faked: timers, timeouts and abort signals run as usual.
	jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "hrtime", "performance"] });
	fake.reset();
	snapshots.splice(0);
	senders.splice(0);
	sent = [];
	jest.clearAllMocks();
	mockDeploymentId = DEPLOYMENT_A;
	setLimiter(new MemoryLimiter());
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PORTAL_HOST = "portal.shield360.test";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	process.env.NEXTAUTH_SECRET = "test-secret-for-encryption";
	process.env.TRUSTED_PROXY_HOPS = "1";
	(getCurrentUser as jest.Mock).mockResolvedValue(null);
	const ca = seedCustomer(fake, { name: "Acme", slug: "acme" });
	seedEntitlement(fake, ca.id);
	const ownerA = seedPortalUser(fake, ca.id, { role: "owner" });
	A = { customer: ca, cookie: `shield360_portal=${await createPortalSession(ownerA.id)}` };
	const cb = seedCustomer(fake, { name: "Beta", slug: "beta" });
	seedEntitlement(fake, cb.id);
	const ownerB = seedPortalUser(fake, cb.id, { role: "owner" });
	B = { customer: cb, cookie: `shield360_portal=${await createPortalSession(ownerB.id)}` };
	snapshot("2026-11", { people: 120, apps: 4 });
});
afterEach(() => {
	jest.useRealTimers();
});
afterAll(() => {
	process.env = saved;
});

describe("daily report", () => {
	it("is CSRF-exempt and its install side runs as a cron job", () => {
		expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN).toContain("/api/portal/usage");
		expect(CRON_JOB_ROUTES).toContain("/api/usage/report/cron");
	});

	it("carries counts and ids only, never an identity", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		expect(sent).toHaveLength(1);
		expect(Object.keys(sent[0].body)).toEqual(["report"]);
		const payload = JSON.parse(Buffer.from(sent[0].body.report.split(".")[1], "base64url").toString("utf8"));
		expect(Object.keys(payload).sort()).toEqual([...REPORT_FIELDS].sort());
		expect(payload).toMatchObject({ licenseId: "lic_acme_1", deploymentId: DEPLOYMENT_A, month: "2026-11", monitoredPeople: 120, productionApps: 4, appCalls: 1000, productVersion: "2.4.1" });
		expect(JSON.stringify(payload)).not.toMatch(/@|Acme|Production/);
	});

	it("pins the first key (trust on first use), then reports without it", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		const first = await report();
		expect(first).toEqual({ state: "on", sent: ["2026-11"] });
		expect(fake.tables.portalUsageKey).toHaveLength(1);
		expect(senders[0].keyPinnedAt).toEqual(NOW);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "portal.usage.key.pin" }), expect.objectContaining({ actorType: "system" }), expect.anything());

		// A day later: no key in the payload; it verifies against the pinned one.
		snapshot("2026-11", { people: 130, apps: 5, computedAt: "2026-11-11T00:41:00.000Z" });
		const later = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
		expect(await report({ now: later })).toEqual({ state: "on", sent: ["2026-11"] });
		const payload = JSON.parse(Buffer.from(sent[1].body.report.split(".")[1], "base64url").toString("utf8"));
		expect(payload.publicKey).toBeUndefined();
		expect(fake.tables.portalUsageReport).toHaveLength(1);
		expect(fake.tables.portalUsageReport[0]).toMatchObject({ monitoredPeople: 130, productionApps: 5, source: "report", customerId: A.customer.id });
	});

	it("is not sent again within the day", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		expect(await report({ now: new Date(NOW.getTime() + 60 * 60 * 1000) })).toMatchObject({ skipped: "not_due" });
		expect(sent).toHaveLength(1);
	});

	it("refuses a different key for a pinned deployment (409) and a tampered report (401)", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		const other = generateInstallKeyPair();
		const forged = signUsageToken(
			{ v: 1, kind: "report", licenseId: "lic_acme_1", deploymentId: DEPLOYMENT_A, month: "2026-11", monitoredPeople: 1, productionApps: 1, appCalls: 1, productVersion: "2.4.1", computedAt: "2026-11-10T09:00:00.000Z", publicKey: other.publicKey },
			other.privateKey
		);
		const mismatch = await Receive.POST(portalRequest("/api/portal/usage", { body: { report: forged } }));
		expect(mismatch.status).toBe(409);
		expect((await mismatch.json()).code).toBe("key_mismatch");

		// The genuine report with one count changed after signing.
		const [prefix, segment, signature] = sent[0].body.report.split(".");
		const payload = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
		delete payload.publicKey;
		const tampered = `${prefix}.${Buffer.from(JSON.stringify({ ...payload, monitoredPeople: 5 })).toString("base64url")}.${signature}`;
		const bad = await Receive.POST(portalRequest("/api/portal/usage", { body: { report: tampered } }));
		expect(bad.status).toBe(401);
		expect(fake.tables.portalUsageReport[0].monitoredPeople).toBe(120);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "portal.usage.report", outcome: "denied" }), expect.anything(), expect.anything());
	});

	it("refuses a key-less report before anything is pinned, and the install sends its key again", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		fake.tables.portalUsageKey.splice(0); // reset by an administrator
		snapshot("2026-11", { people: 121, apps: 4, computedAt: "2026-11-11T00:41:00.000Z" });
		const later = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
		expect(await report({ now: later })).toMatchObject({ error: "http_400" });
		expect(senders[0].keyPinnedAt).toBeNull();
		// After the backoff, the key rides along again and is pinned.
		expect(await report({ now: new Date(later.getTime() + 2 * 60 * 60 * 1000) })).toEqual({ state: "on", sent: ["2026-11"] });
		expect(fake.tables.portalUsageKey).toHaveLength(1);
	});

	it("does not pin a first key that reports under another customer's license", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		fake.tables.issuedLicense.push({ id: "ilB", licenseId: "lic_acme_1", portalCustomerId: B.customer.id, portalDeploymentId: null, revokedAt: null, notBefore: NOW, expiresAt: NOW, createdAt: NOW });
		expect(await report()).toMatchObject({ error: "http_409" });
		expect(fake.tables.portalUsageKey).toHaveLength(0);
		expect(fake.tables.portalUsageReport).toHaveLength(0);
	});

	it("refuses unknown and archived deployments (404)", async () => {
		expect(await report()).toMatchObject({ error: "http_404" });
		register(A.customer.id, DEPLOYMENT_A, { archivedAt: new Date() });
		senders[0].nextAttemptAt = null;
		expect(await report()).toMatchObject({ error: "http_404" });
		expect(fake.tables.portalUsageReport).toHaveLength(0);
	});

	it("keeps one row per deployment and month: a repeat changes nothing, an older count never replaces a newer one", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		const token = sent[0].body.report;
		const again = await Receive.POST(portalRequest("/api/portal/usage", { body: { report: token } }));
		expect(again.status).toBe(200);
		expect((await again.json()).data.months).toEqual([{ month: "2026-11", result: "unchanged" }]);
		expect(fake.tables.portalUsageReport).toHaveLength(1);
		// An older count of the same month, properly signed, does not replace the newer one.
		const { privateKey } = await ensureInstallKey();
		const original = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
		const older = signUsageToken({ ...original, monitoredPeople: 1, computedAt: "2026-11-09T00:41:00.000Z" }, privateKey);
		expect((await (await Receive.POST(portalRequest("/api/portal/usage", { body: { report: older } }))).json()).data.months).toEqual([{ month: "2026-11", result: "unchanged" }]);
		expect(fake.tables.portalUsageReport[0].monitoredPeople).toBe(120);
		// The month before, sent once when final, is a second row.
		snapshot("2026-10", { people: 99, apps: 3, final: true, computedAt: "2026-11-01T00:41:00.000Z" });
		senders[0].lastFinalMonth = null;
		const summary = await report({ now: new Date(NOW.getTime() + 2 * 60 * 60 * 1000) });
		expect(summary.sent).toEqual(["2026-10"]);
		expect(fake.tables.portalUsageReport.map((r) => r.month).sort()).toEqual(["2026-10", "2026-11"]);
		expect(senders[0].lastFinalMonth).toBe("2026-10");
	});

	it("sends nothing when switched off or unlicensed, and backs off after failures", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		expect(await report({ env: { SHIELD360_USAGE_REPORTING: "off" } })).toEqual({ state: "off", sent: [], skipped: "disabled" });
		expect(await runUsageReporting({ now: NOW, env: INSTALL_ENV, fetchImpl: portalFetch, licenseStatus: { required: true, state: "invalid", license: null } })).toMatchObject({ skipped: "not_licensed" });
		expect(await runUsageReporting({ now: NOW, env: { ...INSTALL_ENV, SHIELD360_DEPLOYMENT: "" }, fetchImpl: portalFetch })).toMatchObject({ skipped: "not_required" });
		expect(sent).toHaveLength(0);

		const down = jest.fn(async () => {
			throw new TypeError("fetch failed");
		});
		expect(await report({ fetchImpl: down })).toMatchObject({ error: "network" });
		expect(senders[0]).toMatchObject({ failures: 1, lastError: "network" });
		expect(senders[0].nextAttemptAt).toEqual(new Date(NOW.getTime() + 60 * 60 * 1000));
		expect(await report({ now: new Date(NOW.getTime() + 30 * 60 * 1000), fetchImpl: down })).toMatchObject({ skipped: "backoff" });
		expect(await report({ now: new Date(NOW.getTime() + 61 * 60 * 1000), fetchImpl: down })).toMatchObject({ error: "network" });
		expect(senders[0].failures).toBe(2);
		expect(senders[0].nextAttemptAt).toEqual(new Date(NOW.getTime() + 61 * 60 * 1000 + 2 * 60 * 60 * 1000));
		// Never throws, whatever the transport does.
		expect(down).toHaveBeenCalledTimes(2);
	});

	it("answers only on the portal host, refuses malformed bodies and rate-limits", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		expect((await Receive.POST(portalRequest("/api/portal/usage", { body: { report: "x" }, host: "app.shield360.test" }))).status).toBe(404);
		expect((await Receive.POST(portalRequest("/api/portal/usage", { rawBody: "{not json" }))).status).toBe(400);
		expect((await Receive.POST(portalRequest("/api/portal/usage", { body: { report: "S360U1.e30.AAAA" } }))).status).toBe(400);
		expect((await Receive.POST(portalRequest("/api/portal/usage", { rawBody: JSON.stringify({ report: "x".repeat(40_000) }) }))).status).toBe(413);
		await report();
		const token = sent[0].body.report;
		let last = 200;
		for (let i = 0; i < 12; i++) last = (await Receive.POST(portalRequest("/api/portal/usage", { body: { report: token } }))).status;
		expect(last).toBe(429);
	});
});

describe("offline statement", () => {
	const upload = (cookie: string, statement: string) => Statements.POST(portalRequest("/api/portal/usage/statements", { body: { statement }, cookie }));

	it("round-trips: downloaded on the install, verified and stored by the portal", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		snapshot("2026-10", { people: 99, apps: 3, final: true });
		snapshot("2026-09", { people: 80, apps: 2, final: true });
		const built = await buildUsageStatement({ now: NOW, env: INSTALL_ENV, licenseStatus: LICENSE });
		expect(built.ok).toBe(true);
		if (!built.ok) return;
		expect(built.file.contents.months.map((m) => m.month)).toEqual(["2026-11", "2026-10", "2026-09"]);
		expect(JSON.stringify(built.file.contents)).not.toMatch(/@|Acme/);

		const res = await upload(A.cookie, JSON.stringify(built.file));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ deploymentId: DEPLOYMENT_A, keyPinned: true });
		expect(fake.tables.portalUsageReport.map((r) => r.source)).toEqual(["statement", "statement", "statement"]);
		expect(fake.tables.portalUsageKey[0].pinnedVia).toBe("statement");

		// The same file again: nothing changes.
		const again = await (await upload(A.cookie, JSON.stringify(built.file))).json();
		expect(again.data.months.every((m: Row) => m.result === "unchanged")).toBe(true);
		const listed = await (await Reports.GET(portalRequest("/api/portal/usage/reports", { cookie: A.cookie }))).json();
		expect(listed.data).toHaveLength(3);
		expect((await (await Reports.GET(portalRequest("/api/portal/usage/reports", { cookie: B.cookie }))).json()).data).toHaveLength(0);
	});

	it("refuses an edited file, another customer's install, and an upload without a session", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		const built = await buildUsageStatement({ now: NOW, env: INSTALL_ENV, licenseStatus: LICENSE });
		if (!built.ok) throw new Error("statement");
		const [prefix, segment, signature] = built.file.statement.split(".");
		const edited = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
		edited.months[0].monitoredPeople = 1;
		const forged = `${prefix}.${Buffer.from(JSON.stringify(edited)).toString("base64url")}.${signature}`;
		expect((await upload(A.cookie, forged)).status).toBe(401);
		// Editing only the readable copy changes nothing: the signed token is what counts.
		const relabelled = { ...built.file, contents: { ...built.file.contents, months: [] } };
		expect((await upload(A.cookie, JSON.stringify(relabelled))).status).toBe(200);
		expect(fake.tables.portalUsageReport[0].monitoredPeople).toBe(120);
		expect((await upload(B.cookie, JSON.stringify(built.file))).status).toBe(404);
		expect((await upload("", JSON.stringify(built.file))).status).toBe(401);
		expect((await Statements.POST(portalRequest("/api/portal/usage/statements", { rawBody: "{", cookie: A.cookie }))).status).toBe(400);
	});

	it("verifies a statement against the key the daily report pinned", async () => {
		register(A.customer.id, DEPLOYMENT_A);
		await report();
		const built = await buildUsageStatement({ now: NOW, env: INSTALL_ENV, licenseStatus: LICENSE });
		if (!built.ok) throw new Error("statement");
		expect((await upload(A.cookie, JSON.stringify(built.file))).status).toBe(200);
		// A statement from a different key (another install claiming this id) is refused.
		senders.splice(0);
		await ensureInstallKey();
		const imposter = await buildUsageStatement({ now: NOW, env: INSTALL_ENV, licenseStatus: LICENSE });
		if (!imposter.ok) throw new Error("statement");
		expect((await upload(A.cookie, JSON.stringify(imposter.file))).status).toBe(409);
	});
});

describe("super admin view", () => {
	const admin = () => (getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });

	it("is for platform administrators only", async () => {
		expect((await AdminUsage.GET()).status).toBe(401);
		(getCurrentUser as jest.Mock).mockResolvedValue({ id: "u-owner", email: "owner@acme.test" });
		expect((await AdminUsage.GET()).status).toBe(403);
	});

	it("shows licensed against reported, true-up due past licensed + 10%, and stale installs", async () => {
		const dep = register(A.customer.id, DEPLOYMENT_A);
		register(B.customer.id, "s360d_BBBBBBBBBBBBBBBBBBBB", { createdAt: new Date("2026-08-01T00:00:00Z") });
		fake.tables.issuedLicense.push({
			id: "il1", licenseId: "lic_acme_1", portalCustomerId: A.customer.id, portalDeploymentId: dep.id, users: 100, apps: 10,
			revokedAt: null, notBefore: new Date("2026-01-01T00:00:00Z"), expiresAt: new Date("2027-01-01T00:00:00Z"), createdAt: new Date("2026-01-01T00:00:00Z"),
		});
		snapshot("2026-11", { people: 111, apps: 4 });
		await report();
		admin();
		const body = await (await AdminUsage.GET()).json();
		const acme = body.data.find((c: Row) => c.slug === "acme");
		expect(acme.deployments[0]).toMatchObject({ licensed: { users: 100, apps: 10, licenseId: "lic_acme_1" }, trueUpDue: true, stale: false });
		expect(acme.deployments[0].quarters[0]).toMatchObject({ quarter: "2026-Q4", peakPeople: 111, peopleCeiling: 110 });
		const beta = body.data.find((c: Row) => c.slug === "beta");
		expect(beta.deployments[0]).toMatchObject({ trueUpDue: false, stale: true, lastReceivedAt: null });
	});

	it("resets a pinned key, audited", async () => {
		const dep = register(A.customer.id, DEPLOYMENT_A);
		await report();
		const req = () => new Request(`https://app.shield360.test/api/admin/portal/usage/keys/${dep.id}`, { method: "DELETE", headers: { origin: "https://app.shield360.test", host: "app.shield360.test" } });
		expect((await AdminKey.DELETE(req(), ctx({ id: dep.id }))).status).toBe(401);
		admin();
		expect((await AdminKey.DELETE(req(), ctx({ id: dep.id }))).status).toBe(200);
		expect(fake.tables.portalUsageKey).toHaveLength(0);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "portal.usage.key.reset" }), expect.anything(), expect.anything());
		expect((await AdminKey.DELETE(req(), ctx({ id: dep.id }))).status).toBe(404);
	});
});
