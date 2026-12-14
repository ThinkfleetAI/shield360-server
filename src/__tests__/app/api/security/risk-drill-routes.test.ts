/**
 * @jest-environment node
 *
 * SHIELD: risk drill-down routes (app/api/security/risk/breakdown, /trend,
 * /records, /items/[source]/[id]).
 *
 *   - Each needs policies.read; malformed type, key, window, source or id is
 *     a 400 before anything is read.
 *   - Only the session's environment is read: another environment's alert,
 *     response or case is a 404 and never counts in a breakdown.
 *   - A breakdown's factors and items add up to the score; a trend day opens
 *     what changed.
 *   - The raw record never carries credentials, and shows client addresses as
 *     networks unless the role may see addresses; a case's title and text
 *     stay on the case page.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["securityEntityRisk", "securityAutomationState", "alertEvent", "responseAction", "securityCase", "securityCaseEvent", "user", "edgeSettings"]) {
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
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Breakdown from "@/app/api/security/risk/breakdown/route";
import * as Trend from "@/app/api/security/risk/trend/route";
import * as Records from "@/app/api/security/risk/records/route";
import * as Item from "@/app/api/security/risk/items/[source]/[id]/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";

const session = requireCollectorSession as jest.Mock;
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const ctx = (source: string, id: string) => ({ params: Promise.resolve({ source, id }) });
const NET = "203.0.113.0/24";

async function seed() {
	const a = await mockDb.alertEvent.create({
		data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", kind: "rasp.attack", severity: "critical", title: "SQL injection from 203.0.113.7", body: "token=sk-proj-abcdefghijklmnopqrstuvwxyz123456", status: "firing", occurrences: 3, firedAt: new Date(Date.now() - 3_600_000), lastSeenAt: new Date(), dedupeKey: "k1", link: "/agents", attributes: { clientIp: "203.0.113.7", app: "shop", eventId: "a".repeat(32), authorization: "Bearer zzz" } },
	});
	const other = await mockDb.alertEvent.create({
		data: { organisationId: "org_a", projectId: "proj_b", databaseConfigId: "db_b", kind: "rasp.attack", severity: "critical", title: "Other env", status: "firing", occurrences: 1, firedAt: new Date(), lastSeenAt: new Date(), dedupeKey: "k2", attributes: { clientIp: "203.0.113.8" } },
	});
	const ra = await mockDb.responseAction.create({
		data: { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a", ruleId: "r1", ruleName: "Brute force", targetKind: "client_ip", target: "203.0.113.7", trigger: "auth_failures", observed: 40, threshold: 20, windowSeconds: 60, summary: {}, intended: "block", ttlMinutes: 60, mode: "enforce", outcome: "applied", decidedBy: "rule", createdAt: new Date(Date.now() - 7_200_000) },
	});
	const kase = await mockDb.securityCase.create({
		data: { databaseConfigId: "db_a", title: "Jane Doe exfiltration", description: "Jane Doe copied files", severity: "high", status: "investigating", source: "manual", subjectType: "person", subjectHash: "b".repeat(32), slaDueAt: new Date(Date.now() + 86_400_000), riskScore: 0 },
	});
	return { a, other, ra, kase };
}

beforeEach(() => {
	resetDb();
	granted = ["*"];
	session.mockResolvedValue([null, { databaseConfigId: "db_a", userId: "user_a" }]);
});

describe("breakdown", () => {
	it("needs policies.read and a valid entity", async () => {
		granted = [];
		expect((await Breakdown.GET(get(`/api/security/risk/breakdown?type=client_network&key=${encodeURIComponent(NET)}`))).status).toBe(403);
		granted = ["policies.read"];
		expect((await Breakdown.GET(get("/api/security/risk/breakdown?type=planet&key=x"))).status).toBe(400);
		expect((await Breakdown.GET(get("/api/security/risk/breakdown?type=app"))).status).toBe(400);
		expect((await Breakdown.GET(get(`/api/security/risk/breakdown?type=app&key=${"x".repeat(201)}`))).status).toBe(400);
	});

	it("takes the session environment's score apart, items naming their records, addresses masked", async () => {
		granted = ["policies.read"];
		const { a, other, ra } = await seed();
		const body = await (await Breakdown.GET(get(`/api/security/risk/breakdown?type=client_network&key=${encodeURIComponent(NET)}`))).json();
		const b = body.breakdown;
		expect(b.factors.map((f: any) => f.category).sort()).toEqual(["auth_failure", "detection"]);
		const ids = b.factors.flatMap((f: any) => f.items.map((i: any) => i.id));
		expect(ids.sort()).toEqual([a.id, ra.id].sort());
		expect(ids).not.toContain(other.id);
		expect(b.factors.reduce((s: number, f: any) => s + f.points, 0)).toBeCloseTo(b.score, 0);
		expect(JSON.stringify(body)).not.toContain("203.0.113.7");
		expect(body.trend).toHaveLength(7);
		expect(body.factors.map((f: any) => f.category)).toEqual(expect.arrayContaining(["detection", "auth_failure", "containment", "ioc_match"]));
		expect(body.factors.find((f: any) => f.category === "detection")).toMatchObject({ count: 1 });
		expect(body.factors.find((f: any) => f.category === "containment")).toMatchObject({ count: 0, points: 0 });
	});

	it("explains a stored score whose records have aged out", async () => {
		granted = ["policies.read"];
		await mockDb.securityEntityRisk.create({ data: { databaseConfigId: "db_a", entityType: "app", entityKey: "base316", label: "base316", score: 55, factors: [], computedAt: new Date(Date.now() - 86_400_000), peakScore: 55 } });
		const body = await (await Breakdown.GET(get("/api/security/risk/breakdown?type=app&key=base316"))).json();
		expect(body.breakdown).toBeNull();
		expect(body.stored).toMatchObject({ score: 55 });
		expect(body.factors.map((f: any) => f.category).sort()).toEqual(["anomaly", "detection", "ioc_match", "policy_violation"]);
	});
});

describe("records", () => {
	it("needs policies.read and refuses a bad entity, factor or window before reading", async () => {
		const spy = jest.spyOn(mockDb.alertEvent, "findMany");
		granted = [];
		expect((await Records.GET(get(`/api/security/risk/records?type=app&key=shop`))).status).toBe(403);
		granted = ["policies.read"];
		for (const q of [
			"type=planet&key=x",
			"type=app",
			`type=app&key=${"x".repeat(201)}`,
			"type=app&key=shop&factor=planet",
			"type=app&key=shop&from=nope&to=nope",
			"type=app&key=shop&from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z",
			`type=app&key=shop&from=${encodeURIComponent(new Date().toISOString())}`,
			`type=app&key=shop&from=${encodeURIComponent(new Date(Date.now() - 3_600_000).toISOString())}&to=${encodeURIComponent(new Date(Date.now() - 7_200_000).toISOString())}`,
		])
			expect((await Records.GET(get(`/api/security/risk/records?${q}`))).status).toBe(400);
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it("lists the session environment's records newest first, bounded, each with its detail page, addresses masked", async () => {
		granted = ["policies.read"];
		const spy = jest.spyOn(mockDb.alertEvent, "findMany");
		const { a, other, ra } = await seed();
		const body = await (await Records.GET(get(`/api/security/risk/records?type=client_network&key=${encodeURIComponent(NET)}`))).json();
		const ids = body.records.items.map((i: any) => i.id);
		expect(ids).toEqual([a.id, ra.id]);
		expect(ids).not.toContain(other.id);
		expect(body.records.total).toBe(2);
		const alert = body.records.items[0];
		expect(alert.href).toBe(`/alerts/alert/${a.id}`);
		expect(alert.eventHref).toMatch(/^\/detections\/event\//);
		expect(body.records.items[1].href).toContain("rule=r1");
		expect(JSON.stringify(body)).not.toContain("203.0.113.7");
		// Tenant predicate and a bound on the read.
		const args = spy.mock.calls[0][0] as any;
		expect(args.where.organisationId).toBe("org_a");
		expect(JSON.stringify(args.where)).toContain("db_a");
		expect(args.take).toBeGreaterThan(0);
		expect(args.where.firedAt.gte).toBeInstanceOf(Date);
		spy.mockRestore();
	});

	it("narrows to one factor and one chart bucket", async () => {
		granted = ["policies.read"];
		const { a, ra } = await seed();
		const byFactor = await (await Records.GET(get(`/api/security/risk/records?type=client_network&key=${encodeURIComponent(NET)}&factor=auth_failure`))).json();
		expect(byFactor.records.items.map((i: any) => i.id)).toEqual([ra.id]);
		expect(byFactor.records.category).toBe("auth_failure");
		const from = new Date(Date.now() - 90 * 60_000).toISOString();
		const to = new Date().toISOString();
		const bucket = await (await Records.GET(get(`/api/security/risk/records?type=client_network&key=${encodeURIComponent(NET)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`))).json();
		expect(bucket.records.items.map((i: any) => i.id)).toEqual([a.id]);
		const none = await (await Records.GET(get("/api/security/risk/records?type=person&key=nobody&factor=detection"))).json();
		expect(none.records).toMatchObject({ items: [], total: 0 });
	});
});

describe("trend", () => {
	it("lists the last seven days, opens a day's changes, and refuses a bad window", async () => {
		granted = ["policies.read"];
		const { a } = await seed();
		const t = await (await Trend.GET(get("/api/security/risk/trend"))).json();
		expect(t.points).toHaveLength(7);
		const last = t.points[6];
		const c = await (await Trend.GET(get(`/api/security/risk/trend?from=${encodeURIComponent(last.from)}&to=${encodeURIComponent(last.to)}`))).json();
		expect(c.changes.added.map((i: any) => i.id)).toContain(a.id);
		expect(c.changes.movers.length).toBeGreaterThan(0);
		expect((await Trend.GET(get("/api/security/risk/trend?from=nope&to=nope"))).status).toBe(400);
		expect((await Trend.GET(get(`/api/security/risk/trend?from=${encodeURIComponent(last.to)}&to=${encodeURIComponent(last.from)}`))).status).toBe(400);
		expect((await Trend.GET(get("/api/security/risk/trend?from=2020-01-01T00:00:00Z&to=2020-01-02T00:00:00Z"))).status).toBe(400);
		expect((await Trend.GET(get("/api/security/risk/trend?key=x"))).status).toBe(400);
	});
});

describe("item", () => {
	it("needs policies.read and a valid source and id", async () => {
		granted = [];
		expect((await Item.GET(get("/api/security/risk/items/alert/x"), ctx("alert", "x"))).status).toBe(403);
		granted = ["policies.read"];
		expect((await Item.GET(get("/api/security/risk/items/planet/x"), ctx("planet", "x"))).status).toBe(400);
		expect((await Item.GET(get("/api/security/risk/items/alert/x"), ctx("alert", "../x"))).status).toBe(400);
	});

	it("opens an alert down to its masked raw record, with the event replay and assets", async () => {
		granted = ["policies.read"];
		const { a } = await seed();
		const body = await (await Item.GET(get(`/api/security/risk/items/alert/${a.id}`), ctx("alert", a.id))).json();
		const i = body.item;
		expect(i.category).toBe("detection");
		expect(i.points.base).toBe(30);
		expect(i.entities.map((e: any) => e.entityKey).sort()).toEqual([NET, "shop"].sort());
		expect(i.links.map((l: any) => l.kind)).toEqual(expect.arrayContaining(["event_replay", "actor", "app"]));
		const text = JSON.stringify(i);
		expect(text).not.toContain("203.0.113.7");
		expect(text).not.toContain("Bearer zzz");
		expect(text).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz123456");
		expect(i.timeline.map((t: any) => t.what)).toEqual(["fired", "last_seen"]);
	});

	it("shows the full address only to a role that may see addresses", async () => {
		granted = ["policies.read", "collector.enroll", "collector.policy"];
		const { ra } = await seed();
		const i = (await (await Item.GET(get(`/api/security/risk/items/response_action/${ra.id}`), ctx("response_action", ra.id))).json()).item;
		expect(i.record.target).toBe("203.0.113.7");
		expect(i.category).toBe("auth_failure");
		expect(i.links[0].kind).toBe("response_rule");
	});

	it("is a 404 for another environment's record, and keeps a case's title off", async () => {
		granted = ["policies.read"];
		const { other, kase } = await seed();
		expect((await Item.GET(get(`/api/security/risk/items/alert/${other.id}`), ctx("alert", other.id))).status).toBe(404);
		const i = (await (await Item.GET(get(`/api/security/risk/items/case/${kase.id}`), ctx("case", kase.id))).json()).item;
		expect(JSON.stringify(i)).not.toContain("Jane");
		expect(i.links).toEqual([{ kind: "case", href: `/cases?case=${kase.id}` }]);
		session.mockResolvedValue([null, { databaseConfigId: "db_b", userId: "user_a" }]);
		expect((await Item.GET(get(`/api/security/risk/items/case/${kase.id}`), ctx("case", kase.id))).status).toBe(404);
	});
});
