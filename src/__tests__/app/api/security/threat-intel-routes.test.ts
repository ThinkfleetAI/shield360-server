/**
 * @jest-environment node
 *
 * SHIELD: threat intel and risk routes (app/api/security/threat-intel,
 * app/api/security/risk).
 *
 *   - Reads need policies.read; feeds and indicators need policies.manage.
 *   - Malformed JSON and invalid feeds or indicators are 400s; a feed URL must
 *     be https without credentials (SSRF: checked again with DNS on fetch).
 *   - A feed's credential is stored encrypted and never returned.
 *   - Manual indicators are written as parameters, never spliced into SQL.
 *   - Another environment's feed is a 404; a refresh to a private address
 *     fails with a short code and no response body.
 *   - Risk: the riskiest entities of the session's environment, and one
 *     entity by key.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
const rawCalls: { strings: readonly string[]; values: unknown[] }[] = [];
function resetDb() {
	for (const name of ["threatIntelFeed", "threatIntelIndicator", "threatIntelMatch", "securityEntityRisk", "securityAutomationState", "alertEvent", "responseAction", "securityCase", "securityPlaybook", "user", "edgeSettings", "responseAllowEntry", "auditEvent"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	}
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_a2: { id: "db_a2", projectId: "proj_a", project: { organisationId: "org_a" } } })[where.id as string] ?? null,
	};
	rawCalls.length = 0;
	mockDb.$executeRaw = async (sql: { strings: readonly string[]; values: unknown[] }) => {
		rawCalls.push(sql);
		return (sql.values.find((v) => Array.isArray(v)) as unknown[] | undefined)?.length ?? 0;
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
	currentPrincipal: async () => ({ kind: "user", userId: "user_admin", organisationId: "org_a", permissions: granted, auditor: false }),
	allows: (grants: string[], wanted: string) => grants.includes("*") || grants.includes(wanted),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("dns", () => ({ promises: { lookup: async () => [{ address: "10.0.0.7" }] } }));

import * as Root from "@/app/api/security/threat-intel/route";
import * as Feeds from "@/app/api/security/threat-intel/feeds/route";
import * as Feed from "@/app/api/security/threat-intel/feeds/[id]/route";
import * as Refresh from "@/app/api/security/threat-intel/feeds/[id]/refresh/route";
import * as Indicators from "@/app/api/security/threat-intel/indicators/route";
import * as Lookup from "@/app/api/security/threat-intel/lookup/route";
import * as Risk from "@/app/api/security/risk/route";
import * as Matches from "@/app/api/security/threat-intel/matches/route";
import { clearThreatIntelActivityCache } from "@/lib/security/threat-intel/activity";
import { recordAuditEvent } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";

const session = requireCollectorSession as jest.Mock;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown, url = "http://localhost/api/security/threat-intel") =>
	new Request(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });

const SECRET = "feed-api-key-do-not-show";

beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-for-threat-intel-routes";
});
beforeEach(() => {
	resetDb();
	granted = ["*"];
	session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_admin" }]);
	(recordAuditEvent as jest.Mock).mockClear();
});

describe("feeds", () => {
	it("need policies.manage to add, policies.read to read", async () => {
		granted = ["policies.read"];
		expect((await Root.GET(req("GET"))).status).toBe(200);
		expect((await Feeds.POST(req("POST", { kind: "builtin", collection: "feodo_recommended" }))).status).toBe(403);
		granted = [];
		expect((await Root.GET(req("GET"))).status).toBe(403);
	});

	it("refuse malformed JSON, plain http and credentials in the URL", async () => {
		expect((await Feeds.POST(req("POST", "{"))).status).toBe(400);
		expect((await Feeds.POST(req("POST", { kind: "csv", name: "x", url: "http://feeds.example/x.csv" }))).status).toBe(400);
		expect((await Feeds.POST(req("POST", { kind: "csv", name: "x", url: "https://u:p@feeds.example/x.csv" }))).status).toBe(400);
		expect((await Feeds.POST(req("POST", { kind: "teleport" }))).status).toBe(400);
	});

	it("store the credential encrypted and never return or audit it", async () => {
		const res = await Feeds.POST(req("POST", { kind: "csv", name: "Partner", url: "https://feeds.example/x.csv", credential: { apiKey: SECRET } }));
		expect(res.status).toBe(201);
		const view = await res.json();
		expect(view.hasCredential).toBe(true);
		expect(JSON.stringify(view)).not.toContain(SECRET);
		expect(mockDb.threatIntelFeed.rows[0].credential).toMatch(/^enc:v1:/);
		expect(mockDb.threatIntelFeed.rows[0].credential).not.toContain(SECRET);
		expect(JSON.stringify((recordAuditEvent as jest.Mock).mock.calls)).not.toContain(SECRET);
		const overview = await (await Root.GET(req("GET"))).json();
		expect(JSON.stringify(overview)).not.toContain(SECRET);
		expect(overview.builtins.map((b: { key: string }) => b.key)).toEqual(["feodo_recommended", "spamhaus_drop_v4", "spamhaus_drop_v6"]);
	});

	it("keep another environment's feed out", async () => {
		const view = await (await Feeds.POST(req("POST", { kind: "builtin", collection: "feodo_recommended" }))).json();
		session.mockResolvedValue([null, { databaseConfigId: "db_a2", userId: "user_admin" }]);
		expect((await Feed.PUT(req("PUT", { kind: "builtin", collection: "feodo_recommended" }), ctx(view.id))).status).toBe(404);
		expect((await Feed.DELETE(req("DELETE"), ctx(view.id))).status).toBe(404);
		expect((await Refresh.POST(req("POST"), ctx(view.id))).status).toBe(404);
	});

	it("a refresh to a host that resolves to a private address fails with a code, not the response", async () => {
		const view = await (await Feeds.POST(req("POST", { kind: "txt", name: "Inside", url: "https://intranet.example/list.txt", credential: { apiKey: SECRET } }))).json();
		const res = await Refresh.POST(req("POST"), ctx(view.id));
		expect(res.status).toBe(502);
		const body = await res.json();
		expect(body).toEqual({ status: "failed", code: "blocked_address" });
		expect(mockDb.threatIntelFeed.rows[0]).toMatchObject({ lastStatus: "failed", lastError: "blocked_address", lockedUntil: null });
	});
});

describe("indicators", () => {
	it("are normalised, written as parameters and reported back when invalid", async () => {
		const res = await Indicators.POST(req("POST", { values: "203.0.113.7\nevil[.]example\n'; DROP TABLE x; --", confidence: 90 }));
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ added: 2, rejected: ["'; DROP TABLE x; --"] });
		const sql = rawCalls[0];
		expect(sql.strings.join("?")).not.toContain("evil.example");
		expect(sql.values).toEqual(expect.arrayContaining([["ip", "domain"], ["203.0.113.7", "evil.example"]]));
	});

	it("refuse bad input", async () => {
		expect((await Indicators.POST(req("POST", "nope"))).status).toBe(400);
		expect((await Indicators.POST(req("POST", { values: [] }))).status).toBe(400);
		expect((await Indicators.GET(req("GET", undefined, "http://localhost/api/security/threat-intel/indicators?type=nope"))).status).toBe(400);
		expect((await Lookup.POST(req("POST", { values: "1.2.3.4" }))).status).toBe(400);
	});

	it("are looked up in memory", async () => {
		await mockDb.threatIntelIndicator.create({ data: { databaseConfigId: "db_a", sourceKey: "manual", feedId: null, type: "cidr", value: "198.51.100.0/24", confidence: 70, source: "manual", expiresAt: null } });
		await mockDb.threatIntelIndicator.create({ data: { databaseConfigId: "db_a2", sourceKey: "manual", feedId: null, type: "ip", value: "203.0.113.9", confidence: 70, source: "manual", expiresAt: null } });
		const body = await (await Lookup.POST(req("POST", { values: ["198.51.100.20", "203.0.113.9"] }))).json();
		expect(body.results[0].matches).toHaveLength(1);
		// Another environment's indicator is not this one's.
		expect(body.results[1].matches).toHaveLength(0);
	});
});

describe("risk", () => {
	it("scores the environment on first read and lists the riskiest", async () => {
		await mockDb.alertEvent.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", kind: "threat_intel.match", severity: "critical", firedAt: new Date(), attributes: { clientIp: "203.0.113.7", confidence: 90 } } });
		await mockDb.alertEvent.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a2", kind: "rasp.attack", severity: "critical", firedAt: new Date(), attributes: { app: "other-env" } } });
		const view = await (await Risk.GET(req("GET", undefined, "http://localhost/api/security/risk"))).json();
		expect(view.entities.map((e: { label: string }) => e.label)).toEqual(["203.0.113.0/24"]);
		expect(view.entities[0].factors[0].category).toBe("ioc_match");
		const one = await (await Risk.GET(req("GET", undefined, "http://localhost/api/security/risk?type=client_network&key=203.0.113.0%2F24"))).json();
		expect(one.entity.score).toBe(view.entities[0].score);
		expect((await Risk.GET(req("GET", undefined, "http://localhost/api/security/risk?type=planet"))).status).toBe(400);
		expect((await Risk.GET(req("GET", undefined, "http://localhost/api/security/risk?key=x"))).status).toBe(400);
	});
});

// SHIELD: threat intel outcome-first — "Seen in your traffic".
describe("matches seen in traffic", () => {
	const DAY = 86_400_000;
	const url = "http://localhost/api/security/threat-intel/matches";
	beforeEach(() => clearThreatIntelActivityCache());

	async function seed() {
		const now = Date.now();
		const a = await mockDb.threatIntelMatch.create({ data: { databaseConfigId: "db_a", indicatorId: "ind_1", type: "ip", value: "203.0.113.7", field: "edge_client", confidence: 90, source: "Feodo", count: 4, firstAt: new Date(now - 3 * DAY), lastAt: new Date(now - 3_600_000) } });
		const b = await mockDb.threatIntelMatch.create({ data: { databaseConfigId: "db_a", indicatorId: "ind_2", type: "domain", value: "evil.example", field: "egress_domain", confidence: 60, source: "manual", count: 2, firstAt: new Date(now - 20 * DAY), lastAt: new Date(now - 10 * DAY) } });
		await mockDb.threatIntelMatch.create({ data: { databaseConfigId: "db_a", indicatorId: "ind_3", type: "ip", value: "198.51.100.1", field: "edge_client", confidence: 90, source: "Feodo", count: 1, firstAt: new Date(now - 60 * DAY), lastAt: new Date(now - 40 * DAY) } });
		await mockDb.threatIntelMatch.create({ data: { databaseConfigId: "db_a2", indicatorId: "ind_9", type: "ip", value: "192.0.2.1", field: "edge_client", confidence: 90, source: "Feodo", count: 1, firstAt: new Date(now - DAY), lastAt: new Date(now - 60_000) } });
		const alert = await mockDb.alertEvent.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", kind: "threat_intel.match", severity: "critical", firedAt: new Date(now - 3_600_000), lastSeenAt: new Date(now - 3_600_000), attributes: { matchId: a.id, involved: "checkout", involvedKind: "app", seen: 4, blocked: 4 } } });
		// Another environment's detection naming this environment's match is never joined.
		await mockDb.alertEvent.create({ data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a2", kind: "threat_intel.match", severity: "critical", firedAt: new Date(now), lastSeenAt: new Date(now), attributes: { matchId: b.id, involved: "other-env" } } });
		await mockDb.threatIntelIndicator.create({ data: { databaseConfigId: "db_a", sourceKey: "manual", feedId: null, type: "ip", value: "203.0.113.7", confidence: 70, source: "manual", expiresAt: null } });
		return { a, b, alert };
	}

	it("need policies.read", async () => {
		granted = [];
		expect((await Matches.GET(req("GET", undefined, url))).status).toBe(403);
	});

	it("count 24 hours / 7 / 30 days and join each match to its detection, in the caller's environment only", async () => {
		const { a, b, alert } = await seed();
		granted = ["policies.read"];
		const res = await Matches.GET(req("GET", undefined, url));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.counts).toEqual({ day: 1, week: 1, month: 2 });
		expect(body.items.map((x: { id: string }) => x.id)).toEqual([a.id, b.id]);
		expect(body.items[0]).toMatchObject({ alertId: alert.id, involved: "checkout", involvedKind: "app", blocked: true });
		expect(body.items[1]).toMatchObject({ alertId: null, involved: null, blocked: null });
		expect(body.indicatorsChecked).toBe(1);
		expect(body.feedsOn).toBe(0);
	});

	it("are cached briefly per environment", async () => {
		await seed();
		const first = await (await Matches.GET(req("GET", undefined, url))).json();
		await mockDb.threatIntelMatch.create({ data: { databaseConfigId: "db_a", indicatorId: "ind_5", type: "ip", value: "203.0.113.8", field: "edge_client", confidence: 90, source: "Feodo", count: 1, firstAt: new Date(), lastAt: new Date() } });
		const second = await (await Matches.GET(req("GET", undefined, url))).json();
		expect(second.counts).toEqual(first.counts);
		clearThreatIntelActivityCache("db_a");
		const third = await (await Matches.GET(req("GET", undefined, url))).json();
		expect(third.counts.day).toBe(first.counts.day + 1);
	});
});
