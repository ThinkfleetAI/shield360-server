/**
 * @jest-environment node
 *
 * SHIELD: agent authorization — reviews as evidence and what ties the feature
 * into the rest of Shield360: the agents.authorized check (ISO/IEC 42001
 * A.3.2, A.9.2; EU AI Act Art. 14, 26; OWASP ASI03), the evidence counts with
 * the late-review grace, the evidence package's section, the overdue-review
 * alert (once per due date), the permissions and the migration (additive
 * only), the Security module, the data inventory and the page matcher.
 */
import { readFileSync, readdirSync } from "fs";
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

import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { evidenceChecksOf } from "@/lib/platform/governance/controls/evaluate";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { agentAuthorizationCsv, agentAuthorizationEvidence, readAgentAuthorizationPeriod, REVIEW_GRACE_DAYS } from "@/lib/platform/agent-authorization/evidence";
import { runAgentReviewOverdueAlerts } from "@/lib/platform/agent-authorization/alerts";
import { alertKind } from "@/lib/alerts/kinds";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared } from "@/lib/rbac/catalog";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";
import { moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

// SHIELD: functional roles — Security and Finance came after these migrations; their stored rows are created with the catalog's grants.
const LATER_ROLES = ["security", "finance"];

const NOW = new Date("2026-10-14T12:00:00.000Z");
const DAY = 86_400_000;
const CLIENT = join(__dirname, "../../../../..");
const MIGRATION_NAME = "20261024090000_agent_authorization";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");

const profileRow = (agentId: string, patch: Record<string, unknown> = {}) => ({
	id: `p_${agentId}`,
	databaseConfigId: "cfg_a",
	agentId,
	ownerUserId: "u_owner",
	purpose: "A purpose of some length.",
	riskTier: "medium",
	models: [],
	destinations: [],
	dailySpendUsd: null,
	monthlySpendUsd: null,
	reviewIntervalDays: 30,
	lastReviewedAt: null,
	reviewOverdueAlertedFor: null,
	killedAt: null,
	createdAt: new Date(NOW.getTime() - 10 * DAY),
	...patch,
});

function seed() {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" });
	t("agentIdentity").push(
		{ id: "ag_ok", name: "fresh-agent", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_late", name: "late-agent", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_none", name: "unenrolled-agent", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_gone", name: "revoked-agent", databaseConfigId: "cfg_a", revokedAt: new Date(NOW.getTime() - DAY) },
		{ id: "ag_elsewhere", name: "other-env", databaseConfigId: "cfg_b", revokedAt: null }
	);
	t("agentAuthorizationProfile").push(
		profileRow("ag_ok"),
		// Due 5 days ago: late, inside the grace.
		profileRow("ag_late", { lastReviewedAt: new Date(NOW.getTime() - 35 * DAY) }),
		profileRow("ag_elsewhere", { databaseConfigId: "cfg_b", lastReviewedAt: new Date(NOW.getTime() - 400 * DAY) })
	);
	t("agentGrant").push({ id: "g1", agentId: "ag_none", databaseConfigId: "cfg_a" });
	t("agentAuthorizationDecision").push(
		{ id: "d1", databaseConfigId: "cfg_a", agentId: "ag_ok", outcome: "allow", point: "mcp_gateway", createdAt: new Date(NOW.getTime() - DAY) },
		{ id: "d2", databaseConfigId: "cfg_a", agentId: "ag_ok", outcome: "deny", point: "ai_proxy", createdAt: new Date(NOW.getTime() - DAY) },
		{ id: "d3", databaseConfigId: "cfg_a", agentId: "ag_ok", outcome: "deny", point: "simulate", createdAt: new Date(NOW.getTime() - DAY) },
		{ id: "d4", databaseConfigId: "cfg_b", agentId: "ag_elsewhere", outcome: "deny", point: "ai_proxy", createdAt: new Date(NOW.getTime() - DAY) }
	);
	t("agentAccessReview").push({ id: "r1", databaseConfigId: "cfg_a", agentId: "ag_ok", reviewerUserId: "u_owner", outcome: "attested", removedGrants: 0, policyVersion: "abc", createdAt: new Date(NOW.getTime() - 2 * DAY) });
}

beforeEach(() => {
	jest.clearAllMocks();
	seed();
});

const window = { start: new Date(NOW.getTime() - 30 * DAY), end: NOW };

describe("the agents.authorized check", () => {
	const check = (patch: Record<string, unknown>) => CHECKS["agents.authorized"]({ ...goodEvidence(), agentAuthorization: { agents: 3, enrolled: 3, unenrolled: 0, overdueReviews: 0, reviews: 1, decisions: { allow: 1, deny: 1, needsApproval: 0 }, ...patch } } as never);

	it("is met, a gap, not applicable or unavailable as the evidence says", () => {
		expect(check({}).status).toBe("met");
		expect(check({ unenrolled: 1 }).status).toBe("gap");
		expect(check({ overdueReviews: 1 }).status).toBe("gap");
		expect(check({ agents: 0, enrolled: 0 }).status).toBe("not_applicable");
		expect(CHECKS["agents.authorized"]({ ...goodEvidence(), agentAuthorization: null } as never).status).toBe("no_evidence");
	});

	it("backs ISO/IEC 42001 A.3.2 and A.9.2, EU AI Act Art. 14 and 26, NIST AI RMF GOVERN-2.1, GOVERN-3.2, MAP-3.3 and MAP-3.5, OWASP ASI03, and US federal M-25-21 4(b)(v) and M-26-14 B.5", () => {
		const backed = POLICY_PACKS.flatMap((p) => p.controls.filter((c) => evidenceChecksOf(p, c).includes("agents.authorized")).map((c) => `${p.framework}:${c.control_id}`));
		expect(backed.sort()).toEqual(["eu_ai_act:Art.14", "eu_ai_act:Art.26", "iso_42001:A.3.2", "iso_42001:A.9.2", "nist_ai_rmf:GOVERN-2.1", "nist_ai_rmf:GOVERN-3.2", "nist_ai_rmf:MAP-3.3", "nist_ai_rmf:MAP-3.5", "owasp_asi:ASI03", "us_federal_ai:M-25-21 4(b)(v)", "us_federal_ai:M-26-14 B.5"].sort());
	});
});

describe("evidence", () => {
	it("counts live agents in this environment, a late review only past the grace, and decisions without simulations", async () => {
		const e = await agentAuthorizationEvidence("cfg_a", window, NOW);
		expect(e).toMatchObject({ agents: 3, enrolled: 2, unenrolled: 1, overdueReviews: 0, reviews: 1, decisions: { allow: 1, deny: 1, needsApproval: 0 } });
		const later = await agentAuthorizationEvidence("cfg_a", window, new Date(NOW.getTime() + REVIEW_GRACE_DAYS * DAY));
		expect(later.overdueReviews).toBe(1);
	});

	it("lists every agent with its owner, purpose and review in the package, and defuses formulas in the CSV", async () => {
		fake.table("agentAuthorizationProfile")[0].purpose = "=HYPERLINK(\"x\")";
		const period = await readAgentAuthorizationPeriod("cfg_a", "2026-09-14", "2026-10-14", 1000, NOW);
		expect(period.agents.map((a) => a.agentId).sort()).toEqual(["ag_gone", "ag_late", "ag_none", "ag_ok"]);
		expect(period.agents.find((a) => a.agentId === "ag_late")).toMatchObject({ enrolled: true, reviewOverdue: true, ownerUserId: "u_owner" });
		expect(period.agents.find((a) => a.agentId === "ag_none")).toMatchObject({ enrolled: false, grants: 1 });
		expect(period.reviews.map((r) => r.id)).toEqual(["r1"]);
		const csv = agentAuthorizationCsv(period);
		expect(csv.split("\r\n")[0]).toContain("agent_id,name,enrolled,owner_user_id,purpose");
		expect(csv).toContain("'=HYPERLINK");
		expect(csv).not.toMatch(/s360a_/);
	});
});

describe("the overdue review alert", () => {
	it("is raised once per due date, for live agents in reach of the Security module, with no free text", async () => {
		fake.table("agentAuthorizationProfile")[1].purpose = "SECRET PURPOSE TEXT";
		const emit = jest.fn(async () => undefined);
		const first = await runAgentReviewOverdueAlerts(NOW, { emit });
		// Every environment is looked at; one with no organisation (cfg_b here) raises nothing.
		expect(first).toMatchObject({ overdue: 2, alerts: 1 });
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "agent_authorization.review_overdue", databaseConfigId: "cfg_a", link: "/agent-authorization?agent=ag_late" }));
		expect(JSON.stringify(emit.mock.calls)).not.toContain("SECRET PURPOSE TEXT");
		const second = await runAgentReviewOverdueAlerts(NOW, { emit });
		expect(second.alerts).toBe(0);
	});

	it("is a registered alert kind, with the elevation and kill switch kinds", () => {
		expect(alertKind("agent_authorization.review_overdue")).toMatchObject({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 });
		expect(alertKind("agent_authorization.kill_switch")?.defaultSeverity).toBe("critical");
		expect(alertKind("agent_authorization.elevation_requested")).toBeDefined();
	});
});

describe("permissions and the migration", () => {
	const keys = ["agent_authorization.read", "agent_authorization.manage", "agent_authorization.review", "agent_authorization.approve", "agent_delegation.read", "agent_delegation.write", "agent_delegation.delete"];

	it("declares every permission in dot form, and only read keys read", () => {
		for (const key of keys) {
			expect(isDeclared(key)).toBe(true);
			expect(PERMISSIONS.find((p) => p.key === key)?.group).toBe("Credentials");
		}
		expect(isReadAccessKey("agent_authorization.read")).toBe(true);
		expect(isReadAccessKey("agent_authorization.manage")).toBe(false);
		expect(isReadAccessKey("agent_authorization.approve")).toBe(false);
	});

	it("writes the same grants into the stored system roles as the code ships", () => {
		for (const key of keys) {
			const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", '${key}')`))!;
			expect(statement).toBeDefined();
			const roles = (/"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "").split(",").map((k) => k.trim().replace(/'/g, "")).sort();
			// SHIELD: managed services — the provider role came after this migration; its stored row is created with the catalog's grants.
			const shipped = SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "provider" && !LATER_ROLES.includes(r.key) && r.permissions.includes(key)).map((r) => r.key).sort();
			expect(roles).toEqual(shipped);
			expect(MIGRATION).toContain(`NOT ('${key}' = ANY("permissions"))`);
		}
	});

	it("is additive: no drop, no rename, no type change, no rewrite of existing rows; old grants keep every action", () => {
		const sql = MIGRATION.replace(/--.*$/gm, "");
		expect(sql).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bTRUNCATE\b|(?<!ON )\bDELETE\b/);
		expect(sql).not.toMatch(/UPDATE\s+"agent_grant"/i);
		expect(sql).toMatch(/ALTER TABLE "agent_grant" ADD COLUMN\s+"actions" TEXT\[\] DEFAULT ARRAY\['read', 'write', 'delete'\]::TEXT\[\]/);
		expect(sql).not.toMatch(/ADD COLUMN[^,;]*NOT NULL(?! DEFAULT)/);
		const updates = sql.match(/UPDATE\s+"(\w+)"/g) ?? [];
		expect(new Set(updates)).toEqual(new Set(['UPDATE "roles"']));
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d/.test(n)).sort();
		// Each of the feature's migrations after the first only adds. (Other
		// features' later migrations are theirs to check.)
		const ours = migrations.slice(migrations.indexOf(MIGRATION_NAME));
		expect(ours[0]).toBe(MIGRATION_NAME);
		for (const later of ours.slice(1).filter((name) => /_agent_authorization_/.test(name))) {
			const added = readFileSync(join(CLIENT, `prisma/migrations/${later}/migration.sql`), "utf8").replace(/--.*$/gm, "");
			expect(added).not.toMatch(/\bDROP\b|\bRENAME\b|ALTER COLUMN|\bTRUNCATE\b|\bDELETE\b|\bUPDATE\b/);
			expect(added).not.toMatch(/ADD COLUMN[^,;]*NOT NULL(?! DEFAULT)/);
		}
	});
});

describe("the rest of Shield360", () => {
	it("is a Security screen; the agents' own checks never close with a module", () => {
		expect(moduleForPagePath("/agent-authorization")).toBe("security");
		expect(moduleForApiPath("/api/agent-authorization")).toBe("security");
		expect(moduleForApiPath("/api/agent-authorization/agents/x/kill")).toBe("security");
		const { RUNTIME_API_ROUTES } = jest.requireActual("@/lib/modules/routes");
		expect(Object.keys(RUNTIME_API_ROUTES)).toEqual(expect.arrayContaining(["/api/agent-authorization/check", "/api/agent-authorization/request-access"]));
	});

	it("classifies its four tables for export and deletion", () => {
		for (const name of ["AgentAuthorizationProfile", "AgentAuthorizationDecision", "AgentElevationRequest", "AgentAccessReview"] as const) {
			expect(POSTGRES_MODELS[name]).toMatchObject({ export: { include: true, scope: "config" }, deletion: { kind: "explicit" } });
		}
	});

	it("puts the page behind the sign-in matcher", () => {
		const middleware = readFileSync(join(CLIENT, "src/middleware.ts"), "utf8");
		expect(middleware).toContain('"/agent-authorization"');
		expect(middleware).toContain('"/agent-authorization/:path*"');
	});
});
