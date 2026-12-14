/**
 * @jest-environment node
 *
 * SHIELD: what ties detection rules into the rest of Shield360: the alert
 * kind, the scan's job and its cron-only route, the migration beside the
 * schema, and the risk register's knowledge of the source.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { alertKind } from "@/lib/alerts/kinds";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { DETECTION_SCAN_CRON_ID, DETECTION_SCAN_ROUTE, restoreDetectionScanCron } from "@/lib/platform/detections/cron";
import { RISK_RULES } from "@/lib/platform/governance/risk/types";
import { isDeclared, isOrganisationLevel } from "@/lib/rbac/catalog";
import { SIGNALS } from "@/lib/platform/detections/signals";

const CLIENT = join(__dirname, "../../../../..");

it("registers detection.match with a description and an hour's dedupe", () => {
	expect(alertKind("detection.match")).toMatchObject({ source: "event", defaultSeverity: "warning", dedupeWindowMinutes: 60 });
	expect(alertKind("detection.match")?.description).toBeTruthy();
});

it("schedules the scan every five minutes against a cron-only route", async () => {
	await restoreDetectionScanCron("http://localhost:3000");
	expect(upsertJob).toHaveBeenCalledWith(expect.objectContaining({ id: DETECTION_SCAN_CRON_ID, schedule: "*/5 * * * *", envVars: { API_URL: "http://localhost:3000", CRON_ID: DETECTION_SCAN_CRON_ID } }));
	expect(CRON_JOB_ROUTES).toContain(DETECTION_SCAN_ROUTE);
	const script = readFileSync(join(CLIENT, "scripts/governance/detection-scan.js"), "utf8");
	expect(script).toContain(DETECTION_SCAN_ROUTE);
	expect(script).toContain("X-CRON-JOB");
	expect(readFileSync(join(CLIENT, "src/lib/startup/node.ts"), "utf8")).toContain("restoreDetectionScanCron");
	expect(existsSync(join(CLIENT, "src/app/api/rule-engine/detections/cron/route.ts"))).toBe(true);
});

it("creates every table the schema maps, with its keys", () => {
	const migration = readFileSync(join(CLIENT, "prisma/migrations/20261001150000_detection_engine/migration.sql"), "utf8");
	const schema = readFileSync(join(CLIENT, "prisma/schema.prisma"), "utf8");
	for (const table of ["detection_rules", "detection_rule_versions", "detection_group_states"]) {
		expect(schema).toContain(`@@map("${table}")`);
		expect(migration).toContain(`CREATE TABLE "${table}"`);
	}
	expect(migration).toContain(`"detection_rule_versions_rule_id_version_key"`);
	expect(migration).toContain(`"detection_group_states_rule_id_group_key_key"`);
	expect(migration).toContain(`REFERENCES "databaseconfig"("id") ON DELETE CASCADE`);
});

const DETECTION_READ = "collector.read";
const DETECTION_MANAGE = "rule_engine.configure";

it("uses declared, project-level permissions", () => {
	for (const key of [DETECTION_READ, DETECTION_MANAGE, ...SIGNALS.map((s) => s.permission)]) expect(isDeclared(key)).toBe(true);
	expect(isOrganisationLevel(DETECTION_READ)).toBe(false);
	expect(isOrganisationLevel(DETECTION_MANAGE)).toBe(false);
});

it("lets the risk register show a detection as an observed source", () => {
	expect(RISK_RULES).toContain("detection");
});
