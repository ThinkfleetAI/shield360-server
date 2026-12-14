/**
 * @jest-environment node
 *
 * SHIELD: agent identity coverage — orphaned owners. An enrolled agent whose
 * owner is no longer an active member of the organisation (removed, an
 * Auditor, or deactivated by SCIM) is orphaned: counted in the evidence,
 * flagged on the list, alerted once per owner it was orphaned from (on the
 * removal and by the daily job), and resolved by reassigning it to an active
 * member of the same organisation. Another organisation's members, configs
 * and agents are never read or touched.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { createFakeDb } from "../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { activeOwnerIds, ownerStateOf } from "@/lib/platform/agent-authorization/members";
import { onMemberLeftOrganisation, parseOwnerInput, reassignOwner, runAgentOrphanedOwnerAlerts } from "@/lib/platform/agent-authorization/ownership";
import { agentAuthorizationCsv, agentAuthorizationEvidence, readAgentAuthorizationPeriod } from "@/lib/platform/agent-authorization/evidence";
import { agentList } from "@/lib/platform/agent-authorization/overview";
import { alertKind } from "@/lib/alerts/kinds";

const NOW = new Date("2026-10-14T12:00:00.000Z");
const DAY = 86_400_000;
const CLIENT = join(__dirname, "../../../../..");

const profile = (agentId: string, ownerUserId: string, patch: Record<string, unknown> = {}) => ({
	id: `p_${agentId}`,
	databaseConfigId: "cfg_a",
	agentId,
	ownerUserId,
	purpose: "A purpose of some length.",
	riskTier: "medium",
	models: [],
	destinations: [],
	environments: [],
	dailySpendUsd: null,
	monthlySpendUsd: null,
	requireKnownDelegator: false,
	elevationAllowed: true,
	reviewIntervalDays: 90,
	lastReviewedAt: null,
	reviewOverdueAlertedFor: null,
	orphanAlertedOwnerId: null,
	killedAt: null,
	killedByUserId: null,
	killReason: "",
	createdByUserId: "u_admin",
	createdAt: new Date(NOW.getTime() - 10 * DAY),
	updatedAt: new Date(NOW.getTime() - 10 * DAY),
	...patch,
});

function seed() {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_a2", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push(
		{ id: "u_active", email: "active@northwind.example", name: "Active Owner" },
		{ id: "u_gone", email: "gone@northwind.example", name: "Gone Owner" },
		{ id: "u_scim_off", email: "off@northwind.example", name: "Deactivated Owner" },
		{ id: "u_aud", email: "aud@x.example", name: "Auditor" },
		{ id: "u_new", email: "new@northwind.example", name: "New Owner" }
	);
	t("organisationUser").push(
		{ organisationId: "org_a", userId: "u_active", role: "member" },
		// A protected member SCIM could not remove: the membership stays, the provider says inactive.
		{ organisationId: "org_a", userId: "u_scim_off", role: "owner" },
		{ organisationId: "org_a", userId: "u_aud", role: "auditor" },
		{ organisationId: "org_a", userId: "u_new", role: "member" },
		// u_gone left org_a but is still a member of org_b.
		{ organisationId: "org_b", userId: "u_gone", role: "admin" }
	);
	t("scimUser").push({ organisationId: "org_a", userId: "u_scim_off", active: false }, { organisationId: "org_b", userId: "u_active", active: false });
	t("agentIdentity").push(
		{ id: "ag_ok", name: "release-writer", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_gone", name: "triage-bot", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_off", name: "report-bot", description: "", databaseConfigId: "cfg_a2", revokedAt: null, lastUsedAt: null },
		{ id: "ag_killed", name: "killed-bot", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_revoked", name: "revoked-bot", description: "", databaseConfigId: "cfg_a", revokedAt: new Date(NOW.getTime() - DAY), lastUsedAt: null },
		{ id: "ag_unenrolled", name: "loose-bot", description: "", databaseConfigId: "cfg_a", revokedAt: null, lastUsedAt: null },
		{ id: "ag_b", name: "org-b-bot", description: "", databaseConfigId: "cfg_b", revokedAt: null, lastUsedAt: null }
	);
	t("agentAuthorizationProfile").push(
		profile("ag_ok", "u_active"),
		profile("ag_gone", "u_gone"),
		profile("ag_off", "u_scim_off", { databaseConfigId: "cfg_a2" }),
		profile("ag_killed", "u_gone", { killedAt: new Date(NOW.getTime() - DAY) }),
		profile("ag_revoked", "u_gone"),
		// org_b's agent is owned by u_gone, still an active member there.
		profile("ag_b", "u_gone", { databaseConfigId: "cfg_b" })
	);
}

beforeEach(() => {
	jest.clearAllMocks();
	seed();
});

describe("who is an active owner", () => {
	it("is a member of the organization, not an Auditor, and not deactivated by its identity provider", async () => {
		const active = await activeOwnerIds("org_a", ["u_active", "u_gone", "u_scim_off", "u_aud", null, undefined]);
		expect(Array.from(active).sort()).toEqual(["u_active"]);
		// Another organisation's membership and SCIM records speak only for it.
		expect(Array.from(await activeOwnerIds("org_b", ["u_gone", "u_active"]))).toEqual(["u_gone"]);
		expect((await activeOwnerIds(null, ["u_active"])).size).toBe(0);
		expect(ownerStateOf("u_active", active)).toBe("active");
		expect(ownerStateOf("u_gone", active)).toBe("orphaned");
		expect(ownerStateOf(null, active)).toBe("none");
	});
});

describe("evidence and the list", () => {
	it("counts live enrolled agents whose owner left as orphaned, in this environment only", async () => {
		const window = { start: new Date(NOW.getTime() - 30 * DAY), end: NOW };
		// cfg_a: ag_gone is orphaned; killed and revoked agents are not live; ag_ok is fine.
		expect((await agentAuthorizationEvidence("cfg_a", window, NOW)).orphaned).toBe(1);
		// cfg_a2 (same organisation): the SCIM-deactivated owner.
		expect((await agentAuthorizationEvidence("cfg_a2", window, NOW)).orphaned).toBe(1);
		// org_b: the same person is an active member there.
		expect((await agentAuthorizationEvidence("cfg_b", window, NOW)).orphaned).toBe(0);
	});

	it("says in the package and CSV whether each owner is still active", async () => {
		const period = await readAgentAuthorizationPeriod("cfg_a", "2026-09-14", "2026-10-13", 100, NOW);
		const by = Object.fromEntries(period.agents.map((a) => [a.agentId, a.ownerActive]));
		expect(by).toMatchObject({ ag_ok: true, ag_gone: false, ag_unenrolled: null });
		const csv = agentAuthorizationCsv(period).split("\r\n");
		expect(csv[0].endsWith(",token_revoked,owner_active")).toBe(true);
		expect(csv.find((l) => l.includes("triage-bot"))!.endsWith(",no")).toBe(true);
	});

	it("flags the orphaned agent on the list and counts it in the summary", async () => {
		const list = await agentList("cfg_a", NOW);
		const flagged = list.agents.filter((a) => a.ownerOrphaned).map((a) => a.id);
		expect(flagged).toEqual(["ag_gone"]);
		expect(list.summary.orphaned).toBe(1);
		// The owner who left is not named: they are no longer one of this organisation's people.
		expect(list.people.u_gone).toBeUndefined();
	});
});

describe("the orphaned owner alert", () => {
	it("is raised once per owner, for live agents only, naming the agent and never the owner", async () => {
		const emit = jest.fn(async () => undefined);
		const first = await runAgentOrphanedOwnerAlerts({ emit });
		expect(first).toMatchObject({ orphaned: 2, alerts: 2, failed: 0 });
		const calls = emit.mock.calls.map((c) => (c as unknown[])[0] as Record<string, unknown>);
		expect(calls.map((c) => c.link).sort()).toEqual(["/agent-authorization?agent=ag_gone", "/agent-authorization?agent=ag_off"]);
		expect(calls[0]).toMatchObject({ kind: "agent_authorization.owner_orphaned", severity: "warning", organisationId: "org_a" });
		const sent = JSON.stringify(calls);
		for (const secret of ["gone@northwind.example", "Gone Owner", "off@northwind.example", "Deactivated Owner"]) expect(sent).not.toContain(secret);
		expect((await runAgentOrphanedOwnerAlerts({ emit })).alerts).toBe(0);
	});

	it("is raised when the member leaves, for the agents they owned in that organization only", async () => {
		const emit = jest.fn(async () => undefined);
		await onMemberLeftOrganisation("org_a", "u_gone", { emit });
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_a", link: "/agent-authorization?agent=ag_gone" }));
		// org_b's agent, owned by the same person, is untouched.
		expect(fake.table("agentAuthorizationProfile").find((p) => p.agentId === "ag_b")!.orphanAlertedOwnerId).toBeNull();
		// Never throws, whatever it is given.
		await expect(onMemberLeftOrganisation("", "", { emit })).resolves.toBeUndefined();
		fake.db.databaseConfig.findMany.mockRejectedValueOnce(new Error("db down"));
		await expect(onMemberLeftOrganisation("org_a", "u_gone", { emit })).resolves.toBeUndefined();
	});

	it("is a registered alert kind", () => {
		expect(alertKind("agent_authorization.owner_orphaned")).toMatchObject({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 });
	});
});

describe("reassigning the owner", () => {
	it("hands the agent to an active member and lets the alert be raised again for the next owner", async () => {
		const emit = jest.fn(async () => undefined);
		await runAgentOrphanedOwnerAlerts({ emit });
		const result = await reassignOwner("cfg_a", "ag_gone", "u_new", "u_admin");
		expect(result).toEqual({ previousOwnerUserId: "u_gone", wasOrphaned: true });
		const row = fake.table("agentAuthorizationProfile").find((p) => p.agentId === "ag_gone")!;
		expect(row).toMatchObject({ ownerUserId: "u_new", orphanAlertedOwnerId: null, updatedByUserId: "u_admin" });
		expect((await agentList("cfg_a", NOW)).agents.find((a) => a.id === "ag_gone")!.ownerOrphaned).toBe(false);
		// The new owner leaves: orphaned again, alerted again.
		fake.tables.organisationUser = fake.table("organisationUser").filter((r) => r.userId !== "u_new");
		emit.mockClear();
		expect((await runAgentOrphanedOwnerAlerts({ emit })).alerts).toBe(1);
	});

	it("refuses an Auditor, a deactivated or departed person, another organization's member, another environment's agent and an unenrolled one", async () => {
		await expect(reassignOwner("cfg_a", "ag_gone", "u_aud", "u_admin")).rejects.toMatchObject({ status: 400 });
		await expect(reassignOwner("cfg_a", "ag_gone", "u_scim_off", "u_admin")).rejects.toMatchObject({ status: 400 });
		await expect(reassignOwner("cfg_a", "ag_gone", "u_gone", "u_admin")).rejects.toMatchObject({ status: 400 });
		await expect(reassignOwner("cfg_b", "ag_b", "u_active", "u_admin")).rejects.toMatchObject({ status: 400 });
		await expect(reassignOwner("cfg_a", "ag_b", "u_new", "u_admin")).rejects.toMatchObject({ status: 404 });
		await expect(reassignOwner("cfg_a", "ag_unenrolled", "u_new", "u_admin")).rejects.toMatchObject({ status: 409 });
		expect(fake.table("agentAuthorizationProfile").find((p) => p.agentId === "ag_b")!.ownerUserId).toBe("u_gone");
	});

	it("reads only a well-formed user id", () => {
		expect(parseOwnerInput({ ownerUserId: " u_new " })).toEqual({ ownerUserId: "u_new" });
		for (const body of [null, [], "x", {}, { ownerUserId: "" }, { ownerUserId: "a b" }, { ownerUserId: "x".repeat(65) }, { ownerUserId: 7 }]) {
			expect(() => parseOwnerInput(body)).toThrow();
		}
	});
});

describe("wiring", () => {
	const read = (path: string) => readFileSync(join(CLIENT, path), "utf8");

	it("checks for orphaned agents on every way a member leaves, and daily", () => {
		const organisation = read("src/lib/organisation.ts");
		// Removal by hand and the mirrored team removal.
		expect(organisation.match(/await notifyAgentOwnerLeft\(organisationId, userId\)/g)).toHaveLength(2);
		expect(read("src/lib/sso/membership.ts")).toContain("onMemberLeftOrganisation(organisationId, userId)");
		expect(read("src/app/api/governance/controls/history/cron/route.ts")).toContain("runAgentOrphanedOwnerAlerts()");
	});

	it("adds its two columns without touching existing data", () => {
		const sql = read("prisma/migrations/20261025090000_agent_authorization_owner_coverage/migration.sql")
			.split("\n")
			.filter((l) => l.trim() && !l.startsWith("--"));
		expect(sql).toEqual([
			'ALTER TABLE "agent_authorization_profile" ADD COLUMN "orphan_alerted_owner_id" TEXT;',
			'ALTER TABLE "ai_inventory_records" ADD COLUMN "owner_user_id" TEXT;',
		]);
	});
});
