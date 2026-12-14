/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — automatic agent containment: modes, the exempt list,
 * marked-normal, the per-run cap, the kill switch's permission at the moment
 * of the run, an exact undo, and time to contain.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["agentAuthorizationProfile", "agentContainment", "agentRogueScore", "agentGrant", "dataAuthorization"]) mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date(), updatedAt: new Date() }) });
	mockDb.$transaction = async (fn: (tx: unknown) => unknown) => fn(mockDb);
	mockDb.$executeRaw = async () => 0;
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { actOnContainment, containAgents, decideAgent, type AgentCandidate, type ContainDeps } from "@/lib/platform/rogue/contain";
import { AID_DEFAULTS, type AiDefenseSettingsView } from "@/lib/platform/rogue/shared";

const NOW = new Date("2026-11-19T12:00:00Z");
const env = { databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" };
const settings = (over: Partial<AiDefenseSettingsView> = {}): AiDefenseSettingsView => ({ ...AID_DEFAULTS, exemptAgentIds: [], updatedAt: null, updatedByUserId: "user_admin", ...over });
const cand = (id: string, score = 90, over: Partial<AgentCandidate> = {}): AgentCandidate => ({ agentId: id, agentName: `bot-${id}`, score, factors: [], detectedAt: new Date(NOW.getTime() - 1500), trapHit: false, ...over });
const deps = (over: Partial<ContainDeps> = {}): ContainDeps & { alerts: any[]; audits: any[]; kills: string[] } => {
	const alerts: any[] = [];
	const audits: any[] = [];
	const kills: string[] = [];
	return { alerts, audits, kills, mayContain: async () => true, audit: async (r) => void audits.push(r), emit: async (a) => void alerts.push(a), kill: async (_t, agentId) => void kills.push(agentId), ...over };
};
const seedGrants = async (agentId: string) => {
	await mockDb.agentGrant.create({ data: { id: `g_${agentId}_1`, databaseConfigId: "db_a", agentId, expiresAt: null } });
	await mockDb.agentGrant.create({ data: { id: `g_${agentId}_2`, databaseConfigId: "db_a", agentId, expiresAt: new Date("2027-01-01T00:00:00Z") } });
	await mockDb.agentGrant.create({ data: { id: `g_${agentId}_old`, databaseConfigId: "db_a", agentId, expiresAt: new Date("2026-01-01T00:00:00Z") } });
	await mockDb.dataAuthorization.create({ data: { id: `d_${agentId}`, databaseConfigId: "db_a", agentId, enabled: true } });
};

beforeEach(() => resetDb());

describe("decideAgent", () => {
	const facts = { exempt: false, killed: false, open: false, lastMonitoredAt: null, acknowledged: null };
	const s = { agentMode: "auto" as const, agentThreshold: 80 };
	it("acts only over the threshold, or on a trap", () => {
		expect(decideAgent(cand("a", 79), facts, s, NOW)).toEqual({ action: "none", reason: "below_threshold" });
		expect(decideAgent(cand("a", 10, { trapHit: true }), facts, s, NOW)).toEqual({ action: "contain" });
	});
	it("never touches an exempt, killed or already contained agent", () => {
		expect(decideAgent(cand("a"), { ...facts, exempt: true }, s, NOW)).toMatchObject({ reason: "exempt" });
		expect(decideAgent(cand("a"), { ...facts, killed: true }, s, NOW)).toMatchObject({ reason: "killed" });
		expect(decideAgent(cand("a"), { ...facts, open: true }, s, NOW)).toMatchObject({ reason: "open" });
	});
	it("respects mark normal until the score rises 10 more or a day passes", () => {
		const ack = { score: 85, at: new Date(NOW.getTime() - 3_600_000) };
		expect(decideAgent(cand("a", 90), { ...facts, acknowledged: ack }, s, NOW)).toMatchObject({ reason: "marked_normal" });
		expect(decideAgent(cand("a", 95), { ...facts, acknowledged: ack }, s, NOW)).toEqual({ action: "contain" });
		expect(decideAgent(cand("a", 90), { ...facts, acknowledged: { score: 85, at: new Date(NOW.getTime() - 25 * 3_600_000) } }, s, NOW)).toEqual({ action: "contain" });
	});
	it("maps modes, and monitors an agent at most hourly", () => {
		expect(decideAgent(cand("a"), facts, { ...s, agentMode: "monitor" }, NOW)).toEqual({ action: "monitor" });
		expect(decideAgent(cand("a"), { ...facts, lastMonitoredAt: new Date(NOW.getTime() - 60_000) }, { ...s, agentMode: "monitor" }, NOW)).toMatchObject({ reason: "monitored_recently" });
		expect(decideAgent(cand("a"), facts, { ...s, agentMode: "approve" }, NOW)).toEqual({ action: "pending" });
	});
});

describe("containAgents", () => {
	it("monitor mode (the default) records and changes nothing", async () => {
		await seedGrants("a1");
		const d = deps();
		const r = await containAgents(env, [cand("a1")], settings(), NOW, 5, d);
		expect(r.monitored).toBe(1);
		expect(mockDb.agentContainment.rows[0].status).toBe("monitored");
		expect(mockDb.agentGrant.rows.filter((g: any) => g.expiresAt?.getTime() === NOW.getTime())).toHaveLength(0);
		expect(d.alerts).toHaveLength(0);
	});

	it("auto mode suspends live grants and data, audits, alerts, and records time to contain", async () => {
		await seedGrants("a1");
		const d = deps();
		const r = await containAgents(env, [cand("a1")], settings({ agentMode: "auto" }), NOW, 5, d);
		expect(r.contained).toBe(1);
		const row = mockDb.agentContainment.rows[0];
		expect(row).toMatchObject({ status: "contained", killed: false, timeToContainMs: 1500, decidedBy: "system" });
		expect(row.suspendedGrants.map((g: any) => g.id).sort()).toEqual(["g_a1_1", "g_a1_2"]);
		expect(mockDb.agentGrant.rows.find((g: any) => g.id === "g_a1_old").expiresAt.toISOString()).toBe("2026-01-01T00:00:00.000Z");
		expect(mockDb.dataAuthorization.rows[0].enabled).toBe(false);
		expect(d.audits.map((a) => a.action)).toContain("ai_defense.agent_contained");
		expect(d.alerts[0]).toMatchObject({ kind: "ai_security.agent_contained", severity: "critical" });
		expect(JSON.stringify(d.alerts[0].attributes)).not.toContain("a1");
		expect(d.kills).toEqual([]);
	});

	it("pulls the kill switch only when the setting says so", async () => {
		await seedGrants("a1");
		const d = deps();
		await containAgents(env, [cand("a1")], settings({ agentMode: "auto", agentKill: true }), NOW, 5, d);
		expect(d.kills).toEqual(["a1"]);
		expect(mockDb.agentContainment.rows[0].killed).toBe(true);
	});

	it("needs the saver to still hold the kill switch's permission here: otherwise holds and alerts", async () => {
		await seedGrants("a1");
		const d = deps({ mayContain: async () => false });
		const r = await containAgents(env, [cand("a1")], settings({ agentMode: "auto" }), NOW, 5, d);
		expect(r).toMatchObject({ contained: 0, held: 1 });
		expect(mockDb.agentContainment.rows[0]).toMatchObject({ status: "held", reason: "authority_lapsed" });
		expect(mockDb.dataAuthorization.rows[0].enabled).toBe(true);
		expect(d.alerts[0].severity).toBe("critical");
	});

	it("with no saver at all, holds", async () => {
		const r = await containAgents(env, [cand("a1")], settings({ agentMode: "auto", updatedByUserId: null }), NOW, 5, deps());
		expect(r.held).toBe(1);
	});

	it("over the cap contains none, holds them all, one critical alert", async () => {
		for (const id of ["a1", "a2", "a3"]) await seedGrants(id);
		const d = deps();
		const r = await containAgents(env, [cand("a1"), cand("a2"), cand("a3")], settings({ agentMode: "auto" }), NOW, 2, d);
		expect(r).toMatchObject({ contained: 0, held: 3 });
		expect(mockDb.dataAuthorization.rows.every((x: any) => x.enabled)).toBe(true);
		expect(d.alerts.filter((a) => a.kind === "ai_security.containment_held")).toHaveLength(1);
	});

	it("approve mode waits; a person approves, and release restores exactly what was suspended", async () => {
		await seedGrants("a1");
		const d = deps();
		await containAgents(env, [cand("a1")], settings({ agentMode: "approve" }), NOW, 5, d);
		const pending = mockDb.agentContainment.rows[0];
		expect(pending.status).toBe("pending_approval");
		expect(d.alerts[0].kind).toBe("ai_security.agent_containment_pending");
		expect(await actOnContainment(env, pending.id, "approve", "user_b", settings(), NOW, d)).toEqual({ ok: true });
		expect(mockDb.agentContainment.rows[0]).toMatchObject({ status: "contained", decidedBy: "person", decidedByUserId: "user_b" });
		// A person re-granted one in the meantime: release leaves it as they left it.
		const later = new Date(NOW.getTime() + 60_000);
		mockDb.agentGrant.rows.find((g: any) => g.id === "g_a1_2").expiresAt = new Date("2028-01-01T00:00:00Z");
		expect(await actOnContainment(env, pending.id, "release", "user_b", settings(), later, d)).toEqual({ ok: true });
		const byId = Object.fromEntries(mockDb.agentGrant.rows.map((g: any) => [g.id, g.expiresAt?.toISOString() ?? null]));
		expect(byId).toEqual({ g_a1_1: null, g_a1_2: "2028-01-01T00:00:00.000Z", g_a1_old: "2026-01-01T00:00:00.000Z" });
		expect(mockDb.dataAuthorization.rows[0].enabled).toBe(true);
		expect(mockDb.agentContainment.rows[0].status).toBe("released");
		expect(d.audits.map((a) => a.action)).toEqual(expect.arrayContaining(["ai_defense.agent_containment_pending", "ai_defense.agent_contained", "ai_defense.agent_released"]));
	});

	it("refuses another environment's containment, a second decision, and a release of a killed agent", async () => {
		await seedGrants("a1");
		await containAgents(env, [cand("a1")], settings({ agentMode: "auto" }), NOW, 5, deps());
		const id = mockDb.agentContainment.rows[0].id;
		expect(await actOnContainment({ ...env, databaseConfigId: "db_b" }, id, "release", "u", settings(), NOW, deps())).toEqual({ ok: false, reason: "not_found" });
		expect(await actOnContainment(env, id, "approve", "u", settings(), NOW, deps())).toEqual({ ok: false, reason: "conflict" });
		await mockDb.agentAuthorizationProfile.create({ data: { databaseConfigId: "db_a", agentId: "a1", killedAt: NOW } });
		expect(await actOnContainment(env, id, "release", "u", settings(), NOW, deps())).toEqual({ ok: false, reason: "killed" });
	});
});
