/**
 * @jest-environment node
 *
 * What ties the AI risk register into the rest of Shield360: its permissions
 * and the roles that hold them (in the catalog and in the migration that
 * writes the stored system roles), the scan's job and alert kinds, the API
 * key and cron route lists, and the person export and erasure.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { alertKind } from "@/lib/alerts/kinds";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, CRON_JOB_ROUTES } from "@/constants/route";
import { RISK_SCAN_CRON_ID, RISK_SCAN_ROUTE, restoreRiskScanCron } from "@/lib/platform/governance/risk/cron";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";

// SHIELD: functional roles — Security and Finance came after these migrations; their stored rows are created with the catalog's grants.
const LATER_ROLES = ["security", "finance"];

const CLIENT = join(__dirname, "../../../../../..");
const MIGRATION_NAME = "20261001120000_ai_risk_register";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");

function grantedInMigration(permission: string): string[] {
	const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", '${permission}')`));
	if (!statement) return [];
	const keys = /"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "";
	return keys.split(",").map((k) => k.trim().replace(/'/g, "")).sort();
}

// SHIELD: auditor access — the Auditor role came after this migration; its
// stored row is created with the catalog's grants, not updated by it.
const holders = (permission: string) =>
	// SHIELD: managed services — the provider role came after this migration; its stored row is created with the catalog's grants.
	SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "auditor" && r.key !== "provider" && !LATER_ROLES.includes(r.key) && r.permissions.includes(permission))
		.map((r) => r.key)
		.sort();

describe("permissions", () => {
	it("declares risk.read and risk.manage in dot form, under Compliance, as project-level permissions", () => {
		for (const key of ["risk.read", "risk.manage"]) {
			expect(isDeclared(key)).toBe(true);
			expect(PERMISSIONS.find((p) => p.key === key)?.group).toBe("Compliance");
			expect(isOrganisationLevel(key)).toBe(false);
		}
	});

	it("is held by the roles that hold the inventory's matching permission", () => {
		expect(holders("risk.read")).toEqual(holders("inventory.read"));
		expect(holders("risk.manage")).toEqual(holders("inventory.manage"));
		expect(holders("risk.manage")).toEqual(["admin", "compliance"]);
	});

	it("writes the same grants into the stored system roles", () => {
		expect(grantedInMigration("risk.read")).toEqual(holders("risk.read"));
		expect(grantedInMigration("risk.manage")).toEqual(holders("risk.manage"));
		expect(MIGRATION.match(/"is_system" = true/g)).toHaveLength(2);
		expect(MIGRATION).toContain(`NOT ('risk.read' = ANY("permissions"))`);
		expect(MIGRATION).toContain(`NOT ('risk.manage' = ANY("permissions"))`);
	});

	it("sorts after the inventory's migrations", () => {
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		expect(migrations.indexOf(MIGRATION_NAME)).toBeGreaterThan(migrations.indexOf("20261001090000_inventory_accountability"));
	});
});

describe("scan and alerts", () => {
	it("raises kinds the alerts registry knows", () => {
		expect(alertKind("risk.threshold")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 24 * 60 }));
		expect(alertKind("risk.acceptance_expired")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "warning" }));
	});

	it("is registered against a cron-only route, with a script that posts only there with the cron secret", async () => {
		await restoreRiskScanCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: RISK_SCAN_CRON_ID,
				envVars: { API_URL: "http://localhost:3000", CRON_ID: RISK_SCAN_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/governance\/risk-scan\.js$/),
			})
		);
		expect(CRON_JOB_ROUTES).toContain(RISK_SCAN_ROUTE);
		const script = readFileSync(join(CLIENT, "scripts/governance/risk-scan.js"), "utf8");
		expect(script).toContain(RISK_SCAN_ROUTE);
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});
});

describe("API keys", () => {
	it("may download the register export, and nothing else of it", () => {
		const reachable = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
		expect(reachable("/api/governance/risks/export")).toBe(true);
		expect(reachable("/api/governance/risks")).toBe(false);
		expect(reachable("/api/governance/risks/settings")).toBe(false);
	});
});

describe("personal data", () => {
	it("classifies the register for the organization export and for a person's export and erasure", () => {
		expect(POSTGRES_MODELS.AiRisk).toEqual(
			expect.objectContaining({ export: expect.objectContaining({ include: true, set: "ai_risks" }), person: expect.objectContaining({ holds: true, erasure: "field-cleared" }) })
		);
		expect(POSTGRES_MODELS.AiRiskSettings.person).toEqual({ holds: false });
	});
});
