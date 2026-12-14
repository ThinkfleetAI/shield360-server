/**
 * @jest-environment node
 *
 * What ties the AI inventory into the rest of Shield360: its permissions and
 * the roles that hold them (in the catalog and in the migration that writes
 * the stored system roles), the scan's job and alert kind, the links to the
 * other governance views, and the Home overview's Compliance line.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync } from "fs";
import { join } from "path";
import { PERMISSIONS, SYSTEM_ROLES, isDeclared } from "@/lib/rbac/catalog";
import { alertKind } from "@/lib/alerts/kinds";
import { ALLOWED_SHIELD360_ROUTES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, CRON_JOB_ROUTES } from "@/constants/route";
import { INVENTORY_SCAN_CRON_ID, INVENTORY_SCAN_ROUTE, restoreInventoryScanCron } from "@/lib/platform/governance/inventory/cron";
import { relatedViews } from "@/lib/platform/governance/inventory/links";
import { ATTENTION_RULES } from "@/lib/platform/home/overview-rules";

// SHIELD: functional roles — Security and Finance came after these migrations; their stored rows are created with the catalog's grants.
const LATER_ROLES = ["security", "finance"];

const CLIENT = join(__dirname, "../../../../../..");
const MIGRATION = readFileSync(join(CLIENT, "prisma/migrations/20260928180000_ai_inventory/migration.sql"), "utf8");

/** The system role keys an UPDATE in the migration grants a permission to. */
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
	it("declares inventory.read and inventory.manage in dot form", () => {
		for (const key of ["inventory.read", "inventory.manage"]) {
			expect(isDeclared(key)).toBe(true);
			expect(PERMISSIONS.find((p) => p.key === key)?.group).toBe("Compliance");
		}
	});

	it("lets everyone who reads reports read the inventory, and administrators and compliance officers maintain it", () => {
		expect(holders("inventory.read")).toEqual(["admin", "analyst", "compliance", "member", "viewer"]);
		expect(holders("inventory.manage")).toEqual(["admin", "compliance"]);
		expect(SYSTEM_ROLES.find((r) => r.key === "owner")?.permissions).toEqual(["*"]);
	});

	it("writes the same grants into the stored system roles, as the alerts migration does", () => {
		expect(grantedInMigration("inventory.read")).toEqual(holders("inventory.read"));
		expect(grantedInMigration("inventory.manage")).toEqual(holders("inventory.manage"));
		// Only the shipped roles, once each.
		expect(MIGRATION.match(/"is_system" = true/g)).toHaveLength(2);
		expect(MIGRATION.match(/"organisation_id" IS NULL/g)).toHaveLength(2);
		expect(MIGRATION).toContain(`NOT ('inventory.read' = ANY("permissions"))`);
		expect(MIGRATION).toContain(`NOT ('inventory.manage' = ANY("permissions"))`);
	});

	it("sorts after every migration on main", () => {
		const migrations = require("fs").readdirSync(join(CLIENT, "prisma/migrations")).filter((n: string) => /^\d{14}_/.test(n)).sort();
		const own = migrations.indexOf("20260928180000_ai_inventory");
		expect(own).toBeGreaterThan(migrations.indexOf("20260928160000_agent_tests"));
	});
});

describe("API keys", () => {
	it("may download the inventory export, and nothing else of the inventory", () => {
		const reachable = (path: string) => ALLOWED_SHIELD360_ROUTES_WITH_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN.some((p) => path.startsWith(p));
		expect(reachable("/api/governance/inventory/export")).toBe(true);
		expect(reachable("/api/governance/inventory/asset")).toBe(false);
		expect(reachable("/api/governance/inventory")).toBe(false);
	});
});

describe("new-asset scan", () => {
	it("raises a kind the alerts registry knows", () => {
		expect(alertKind("inventory.new_asset")).toEqual(expect.objectContaining({ source: "event", defaultSeverity: "info" }));
	});

	it("is registered against a cron-only route, with a script that posts only there with the cron secret", async () => {
		await restoreInventoryScanCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: INVENTORY_SCAN_CRON_ID,
				envVars: { API_URL: "http://localhost:3000", CRON_ID: INVENTORY_SCAN_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/governance\/inventory-scan\.js$/),
			})
		);
		expect(CRON_JOB_ROUTES).toContain(INVENTORY_SCAN_ROUTE);
		const script = readFileSync(join(CLIENT, "scripts/governance/inventory-scan.js"), "utf8");
		expect(script).toContain(INVENTORY_SCAN_ROUTE);
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});
});

describe("links to the other governance views", () => {
	const views = (key: string, type: string, approval = "not_covered", sources: string[] = []) =>
		relatedViews({ key, type: type as never, approval: approval as never, evidence: sources.map((source) => ({ source }) as never) }).map((v) => v.id);

	it("sends a key to #220's key hygiene, an agent to #224's access review, and use outside the list to #222's report", () => {
		expect(views("api_key:openai_costs:k1", "api_key")).toEqual(["key_hygiene", "approved_list"]);
		expect(views("gateway:ag1", "agent")).toEqual(["access_review", "approved_list"]);
		expect(views("mcp:tr1", "mcp_server")).toEqual(["gateway_services"]);
		expect(views("tool:codex", "tool", "not_approved")).toEqual(["approved_list", "outside_list"]);
		expect(views("vendor:anthropic", "vendor", "approved", ["subscription"])).toEqual(["subscriptions", "approved_list"]);
		expect(relatedViews({ key: "otel:svc|prod", type: "agent", approval: "approved", evidence: [] })[0]).toEqual({ id: "agent", href: "/agents/svc%7Cprod" });
	});
});

describe("Home overview", () => {
	const compliance = { guardLevel: "block" as const, blocked: 0, redacted: 0, warned: 0, activeHolds: 0, failedSignIns: 0, injectionAttempts: 0 };

	it("asks for attention when assets are outside the approved list, and says nothing when it cannot read the inventory", () => {
		expect(ATTENTION_RULES.compliance({ ...compliance, inventory: { notApproved: 4, unreviewed: 9 } })).toEqual([
			{ key: "inventory_not_approved", count: 4, href: "/compliance/ai-inventory?status=not_approved" },
		]);
		expect(ATTENTION_RULES.compliance({ ...compliance, inventory: null })).toEqual([]);
		expect(ATTENTION_RULES.compliance({ ...compliance, inventory: { notApproved: 0, unreviewed: 9 } })).toEqual([]);
	});
});
