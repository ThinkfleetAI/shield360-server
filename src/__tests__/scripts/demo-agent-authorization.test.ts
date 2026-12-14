/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — the demo's Northwind agents: deterministic,
 * in the demo's own environment, cleared by the nightly reset before the
 * agents they name, and telling the stories the page shows: a denied action,
 * a pending elevation, an overdue review and a kill-switched agent, each
 * consistent with the app's own decision and review rules.
 */
import { reviewDueAt } from "@/lib/platform/agent-authorization/alerts";
import { toProfileView } from "@/lib/platform/agent-authorization/state";
import { REASONS } from "@/lib/platform/agent-authorization/types";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

const { buildAgentAuthorization } = require("../../../scripts/demo/lib/agent-authorization");
const { DEMO_TABLES, buildRecords } = require("../../../scripts/demo/lib/postgres");
const { buildWorld } = require("../../../scripts/demo/lib/world");
const { COLLEAGUE_ID_PREFIX } = require("../../../scripts/demo/lib/colleagues");

const NOW = Date.UTC(2026, 9, 14, 12, 0, 0);
const IDS = { organisationId: "demo_org_00000001", projectId: "demo_project_0001", databaseConfigId: "demo_config_00001", userId: "demo_user_0000001" };
const world = buildWorld("northwind");

it("is the same for the same seed and time", () => {
	expect(buildAgentAuthorization(world, IDS, NOW)).toEqual(buildAgentAuthorization(world, IDS, NOW));
});

it("keeps every row in the demo environment, owned by demo colleagues, and the reset clears it before the agents", () => {
	const a = buildAgentAuthorization(world, IDS, NOW);
	for (const list of [a.profiles, a.decisions, a.elevations, a.reviews]) for (const row of list) expect(row.databaseConfigId).toBe(IDS.databaseConfigId);
	for (const p of a.profiles) expect(p.ownerUserId.startsWith(COLLEAGUE_ID_PREFIX)).toBe(true);
	const at = (model: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === model);
	for (const model of ["agentAuthorizationDecision", "agentAccessReview", "agentElevationRequest", "agentAuthorizationProfile"]) {
		expect(at(model)).toBeGreaterThanOrEqual(0);
		expect(at(model)).toBeLessThan(at("agentIdentity"));
		expect(DEMO_TABLES[at(model)].where(IDS)).toEqual({ databaseConfigId: IDS.databaseConfigId });
	}
	for (const d of a.decisions) expect((REASONS as readonly string[]).includes(d.reason)).toBe(true);
});

it("names only agents the demo creates, and enrolls every one", () => {
	const records = buildRecords(world, IDS, NOW);
	const agents = [...records.agents, ...records.dataGateway.agents].map((x: { id: string }) => x.id);
	const named = new Set([...records.agentAuthorization.profiles, ...records.agentAuthorization.decisions, ...records.agentAuthorization.elevations, ...records.agentAuthorization.reviews].map((r: { agentId: string }) => r.agentId));
	for (const id of Array.from(named)) expect(agents).toContain(id);
	expect(records.agentAuthorization.profiles.map((p: { agentId: string }) => p.agentId).sort()).toEqual([...agents].sort());
});

it("tells the page's stories: a denied action, a pending elevation, an overdue review and a kill-switched agent", () => {
	const records = buildRecords(world, IDS, NOW);
	const a = records.agentAuthorization;
	expect(a.decisions.some((d: { outcome: string }) => d.outcome === "deny")).toBe(true);

	const pending = a.elevations.filter((e: { status: string }) => e.status === "submitted");
	expect(pending).toHaveLength(1);
	const waiting = a.decisions.find((d: { outcome: string }) => d.outcome === "needs_approval");
	expect(waiting.elevationId).toBe(pending[0].id);
	// Its approver is never its requester or the agent's owner.
	const release = a.profiles.find((p: { agentId: string }) => p.agentId === pending[0].agentId);
	expect(pending[0].requesterUserId).toBe(release.ownerUserId);

	const overdue = a.profiles.filter((p: Record<string, unknown>) => !p.killedAt && reviewDueAt(toProfileView({ lastReviewedAt: null, killedAt: null, killedByUserId: null, ...p } as never)).getTime() <= NOW);
	expect(overdue.map((p: { agentId: string }) => p.agentId)).toEqual(["demo_agent_release"]);

	const killed = a.profiles.find((p: { killedAt?: Date }) => p.killedAt);
	expect(killed.agentId).toBe("demo_agent_analyst");
	const agent = records.agents.find((x: { id: string }) => x.id === killed.agentId);
	expect(agent.revokedAt).toEqual(killed.killedAt);
	const grant = records.grants.find((g: { agentId: string }) => g.agentId === killed.agentId);
	expect(grant.expiresAt).toEqual(killed.killedAt);
	expect(a.elevations.find((e: { agentId: string }) => e.agentId === killed.agentId).status).toBe("cancelled");
	expect(a.decisions.some((d: { agentId: string; reason: string }) => d.agentId === killed.agentId && d.reason === "kill_switch")).toBe(true);

	// Every demo grant names its actions.
	for (const g of records.grants) expect(g.actions).toEqual(["read"]);
});

it("holds no token, argument or address", () => {
	const text = JSON.stringify(buildAgentAuthorization(world, IDS, NOW));
	expect(text).not.toMatch(/s360a_|@/);
});
