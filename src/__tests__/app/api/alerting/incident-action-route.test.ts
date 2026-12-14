/**
 * @jest-environment node
 *
 * SHIELD: incidents — the signed acknowledge/resolve link route. Opening a
 * link changes nothing; posting it acts once, as the person it was sent to;
 * a forged, expired, reused or unsignable link does nothing.
 */
const { createAlertsDb } = require("../../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: async (record: Record<string, unknown>, actor: Record<string, unknown>) => {
		mockHolder.db.auditEvent.rows.push({ ...record, ...actor });
	},
}));
const mockConsume = jest.fn(async () => ({ allowed: true, resetMs: 1000 }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: (...a: unknown[]) => (mockConsume as any)(...a) }) }));

import { GET, POST } from "@/app/api/alerting/incident-action/route";
import { createActionLink, linkKey, signToken } from "@/lib/incidents/links";

const ORG = "org_a";
let db: any;
let saved: NodeJS.ProcessEnv;

beforeEach(() => {
	saved = { ...process.env };
	Object.assign(process.env, { NEXTAUTH_SECRET: "route-test-secret", NEXTAUTH_URL: "https://app.example.test" });
	db = mockHolder.db = createAlertsDb();
	db.user.rows.push({ id: "user_1", email: "oncall@example.test" });
	db.organisationUser.rows.push({ id: "ou1", organisationId: ORG, userId: "user_1" });
	db.incident.rows.push({
		id: "inc_1",
		organisationId: ORG,
		projectId: "proj_a",
		policyId: null,
		title: "checkout <b>down</b>",
		service: "checkout",
		severity: "critical",
		status: "triggered",
		groupKey: "g",
		openKey: "g",
		escalationLevel: 0,
		escalationLoop: 0,
		nextEscalationAt: new Date(Date.now() + 60_000),
		alertCount: 1,
		firstAlertId: null,
		notifications: 0,
		triggeredAt: new Date(),
		lastAlertAt: new Date(),
	});
	mockConsume.mockClear();
});

afterEach(() => {
	process.env = saved;
});

async function link(action: "acknowledge" | "resolve" = "acknowledge", recipient = { type: "user" as const, id: "user_1" }) {
	const url = await createActionLink({ id: "inc_1", organisationId: ORG }, action, recipient);
	return new URL(url!).searchParams.get("token")!;
}

const post = (token: string) =>
	POST(new Request("https://app.example.test/api/alerting/incident-action", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `token=${encodeURIComponent(token)}` }));

describe("GET /api/alerting/incident-action", () => {
	it("shows a confirmation without changing anything, escaping the title", async () => {
		const token = await link();
		const res = await GET(new Request(`https://app.example.test/api/alerting/incident-action?token=${encodeURIComponent(token)}`));
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('method="post"');
		expect(html).toContain("checkout &lt;b&gt;down&lt;/b&gt;");
		expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
		expect(db.incident.rows[0].status).toBe("triggered");
		expect(db.incidentActionToken.rows[0].usedAt).toBeNull();
	});

	it("refuses a malformed or forged token", async () => {
		expect((await GET(new Request("https://app.example.test/api/alerting/incident-action?token=nope"))).status).toBe(400);
		const forged = signToken({ incidentId: "inc_1", action: "resolve", nonce: "x".repeat(32), expiresAt: new Date(Date.now() + 60_000) }, linkKey({ NEXTAUTH_SECRET: "attacker" })!);
		expect((await GET(new Request(`https://app.example.test/api/alerting/incident-action?token=${encodeURIComponent(forged)}`))).status).toBe(400);
	});
});

describe("POST /api/alerting/incident-action", () => {
	it("acknowledges once, as the person paged, and refuses the link a second time", async () => {
		const token = await link();
		const first = await post(token);
		expect(first.status).toBe(200);
		expect(db.incident.rows[0]).toMatchObject({ status: "acknowledged", acknowledgedByEmail: "oncall@example.test", acknowledgedByUserId: "user_1", nextEscalationAt: null });
		expect(db.incidentEvent.rows.map((e: any) => [e.type, e.actorType])).toContainEqual(["acknowledged", "link"]);
		expect(db.auditEvent.rows.map((a: any) => a.action)).toContain("incident.acknowledged");
		expect((await post(token)).status).toBe(400);
	});

	it("does nothing for a validly signed token that was never issued", async () => {
		const token = signToken({ incidentId: "inc_1", action: "resolve", nonce: "y".repeat(32), expiresAt: new Date(Date.now() + 60_000) }, linkKey()!);
		expect((await post(token)).status).toBe(400);
		expect(db.incident.rows[0].status).toBe("triggered");
	});

	it("refuses a link sent to someone who has left the organization", async () => {
		const token = await link("resolve");
		db.organisationUser.rows.length = 0;
		expect((await post(token)).status).toBe(400);
		expect(db.incident.rows[0].status).toBe("triggered");
	});

	it("resolves through a channel's link with no person named", async () => {
		const token = await link("resolve", { type: "channel" as any, id: "chn_1" } as any);
		expect((await post(token)).status).toBe(200);
		expect(db.incident.rows[0]).toMatchObject({ status: "resolved", resolvedByEmail: null, openKey: null });
	});

	it("is rate limited per caller", async () => {
		mockConsume.mockResolvedValueOnce({ allowed: false, resetMs: 1000 });
		expect((await post("anything")).status).toBe(429);
	});

	it("is unavailable when the deployment cannot sign links", async () => {
		delete process.env.NEXTAUTH_SECRET;
		delete process.env.SHIELD360_VAULT_ENCRYPTION_KEY;
		delete process.env.SHIELD360_INCIDENT_LINK_SECRET;
		expect((await post("v1.a.b")).status).toBe(404);
	});
});
