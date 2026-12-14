/**
 * @jest-environment node
 *
 * What ties the AI analyst into the rest of Shield360: its permissions and the
 * roles that hold them (in the catalog and in the migration that writes the
 * stored system roles), its job and route, the follow-up delivery action, the
 * metered feature, and the person export and erasure.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, CRON_JOB_ROUTES } from "@/constants/route";
import { ANALYST_CRON_ID, ANALYST_CRON_ROUTE, restoreAnalystCron } from "@/lib/platform/analyst/cron";
import { POSTGRES_MODELS } from "@/lib/offboarding/postgres-models";
import { WEBHOOK_EVENT } from "@/lib/alerts/channels/format";

// SHIELD: functional roles — Security and Finance came after these migrations; their stored rows are created with the catalog's grants.
const LATER_ROLES = ["security", "finance"];

const CLIENT = join(__dirname, "../../../../..");
const MIGRATION_NAME = "20261001150000_ai_analyst";
const MIGRATION = readFileSync(join(CLIENT, `prisma/migrations/${MIGRATION_NAME}/migration.sql`), "utf8");

function grantedInMigration(permission: string): string[] {
	const statement = MIGRATION.split(";").find((s) => s.includes(`array_append("permissions", '${permission}')`));
	if (!statement) return [];
	const keys = /"key" IN \(([^)]+)\)/.exec(statement)?.[1] ?? "";
	return keys.split(",").map((k) => k.trim().replace(/'/g, "")).sort();
}

const holders = (permission: string) =>
	// SHIELD: managed services — the provider role came after this migration; its stored row is created with the catalog's grants.
	SYSTEM_ROLES.filter((r) => r.key !== "owner" && r.key !== "provider" && !LATER_ROLES.includes(r.key) && r.permissions.includes(permission))
		.map((r) => r.key)
		.sort();

describe("permissions", () => {
	it("declares analyst.read, analyst.manage and analyst.settings in dot form", () => {
		for (const key of ["analyst.read", "analyst.manage", "analyst.settings"]) {
			expect(isDeclared(key)).toBe(true);
			expect(PERMISSIONS.find((p) => p.key === key)?.group).toBe("Alerts");
		}
	});

	it("keeps the settings organization-level and the findings per environment", () => {
		expect(isOrganisationLevel("analyst.settings")).toBe(true);
		expect(isOrganisationLevel("analyst.read")).toBe(false);
		expect(isOrganisationLevel("analyst.manage")).toBe(false);
	});

	it("gives findings to every role that reads alerts, triage to those that work them, settings to administrators", () => {
		expect(holders("analyst.read")).toEqual(holders("alerts.read"));
		expect(holders("analyst.manage")).toEqual(["admin", "analyst", "compliance"]);
		expect(holders("analyst.settings")).toEqual(["admin"]);
	});

	it("writes the same grants into the stored system roles, once", () => {
		for (const key of ["analyst.read", "analyst.manage", "analyst.settings"]) {
			expect(grantedInMigration(key)).toEqual(holders(key));
			expect(MIGRATION).toContain(`NOT ('${key}' = ANY("permissions"))`);
		}
		expect(MIGRATION.match(/"is_system" = true/g)).toHaveLength(3);
	});

	it("sorts after the risk register's migration", () => {
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		expect(migrations.indexOf(MIGRATION_NAME)).toBeGreaterThan(migrations.indexOf("20261001120000_ai_risk_register"));
	});
});

describe("the job", () => {
	it("is registered against a cron-only route, with a script that posts only there with the cron secret", async () => {
		await restoreAnalystCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: ANALYST_CRON_ID,
				envVars: { API_URL: "http://localhost:3000", CRON_ID: ANALYST_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/analyst\/investigate\.js$/),
			})
		);
		expect(CRON_JOB_ROUTES).toContain(ANALYST_CRON_ROUTE);
		const script = readFileSync(join(CLIENT, "scripts/analyst/investigate.js"), "utf8");
		expect(script).toContain(ANALYST_CRON_ROUTE);
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});

	it("is installed at start-up", () => {
		const instrumentation = readFileSync(join(CLIENT, "src/lib/startup/node.ts"), "utf8");
		expect(instrumentation).toContain('import("@/lib/platform/analyst/cron")');
		expect(instrumentation).toContain("restoreAnalystCron(apiURL)");
	});
});

describe("API keys", () => {
	it("reach none of the analyst's routes", () => {
		const reachable = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
		for (const path of ["/api/analyst/findings", "/api/analyst/investigations", "/api/analyst/settings"]) expect(reachable(path)).toBe(false);
	});
});

describe("notifications", () => {
	it("names the follow-up for every channel format", () => {
		expect(WEBHOOK_EVENT.investigation).toBe("alert.investigation_ready");
	});
});

describe("personal data", () => {
	it("classifies the analyst's models for the organization export and a person's export and erasure", () => {
		expect(POSTGRES_MODELS.AnalystFinding).toEqual(
			expect.objectContaining({
				export: expect.objectContaining({ include: true, set: "analyst_findings" }),
				person: expect.objectContaining({ holds: true, erasure: "field-cleared" }),
			})
		);
		expect(POSTGRES_MODELS.AnalystRun.person.holds).toBe(false);
		expect(POSTGRES_MODELS.AnalystSettings.person.holds).toBe(false);
		expect(POSTGRES_MODELS.AnalystInvestigation.export).toEqual(expect.objectContaining({ include: false }));
	});
});
