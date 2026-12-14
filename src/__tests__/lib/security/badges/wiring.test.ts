/**
 * @jest-environment node
 *
 * SHIELD: "Secured by Shield360" badge — what ties it into the rest of
 * Shield360: the 15-minute job and its cron-only route, the public routes the
 * middleware lets through without a session (and only those), the module
 * tables, the alert kind, and the migration beside the schema.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync } from "fs";
import { join } from "path";
import { alertKind } from "@/lib/alerts/kinds";
import { ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN, ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN, CRON_JOB_ROUTES } from "@/constants/route";
import { APP_BADGE_CRON_ID, APP_BADGE_ROUTE, restoreAppBadgeCron } from "@/lib/security/badges/cron";
import { RUNTIME_API_ROUTES, moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";

const CLIENT = join(__dirname, "../../../../..");
const publicWithoutSession = (path: string) =>
	ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.includes(path) || ALLOWED_SHIELD360_ROUTE_PREFIXES_WITHOUT_TOKEN.some((prefix) => path.startsWith(prefix));

it("evaluates every 15 minutes against a cron-only route", async () => {
	await restoreAppBadgeCron("http://localhost:3000");
	expect(upsertJob).toHaveBeenCalledWith(expect.objectContaining({ id: APP_BADGE_CRON_ID, schedule: "*/15 * * * *" }));
	expect(CRON_JOB_ROUTES).toContain(APP_BADGE_ROUTE);
	const script = readFileSync(join(CLIENT, "scripts/security/badge-evaluate.js"), "utf8");
	expect(script).toContain(APP_BADGE_ROUTE);
	expect(script).toContain("X-CRON-JOB");
	expect(readFileSync(join(CLIENT, "src/lib/startup/node.ts"), "utf8")).toContain("restoreAppBadgeCron");
});

it("lets only the public statement and keys through without a session", () => {
	expect(publicWithoutSession("/api/badges/AbCdEfGhIjKlMnOpQrStUvWx")).toBe(true);
	expect(publicWithoutSession("/api/badges/keys")).toBe(true);
	for (const path of ["/api/app-badges", "/api/app-badges/x", "/api/app-badges/x/evaluate", "/api/app-badges/cron", "/api/badges"]) expect(publicWithoutSession(path)).toBe(false);
});

it("keeps the image and the verification page outside the signed-in middleware", () => {
	const source = readFileSync(join(CLIENT, "src/middleware.ts"), "utf8");
	const matcher = /matcher:\s*\[([\s\S]*?)\]/.exec(source)![1];
	expect(matcher).not.toMatch(/"\/badge|"\/verify/);
});

it("puts the settings in Security and never gates the public routes", () => {
	expect(moduleForApiPath("/api/app-badges")).toBe("security");
	expect(moduleForApiPath("/api/badges/AbCdEfGhIjKlMnOpQrStUvWx")).toBe("security");
	expect(Object.keys(RUNTIME_API_ROUTES)).toContain("/api/badges");
	expect(moduleForPagePath("/verify/badge/x")).toBe("core");
});

it("registers badge.revoked as a warning", () => {
	expect(alertKind("badge.revoked")).toMatchObject({ source: "event", defaultSeverity: "warning" });
});

it("creates the table the schema maps, with its keys", () => {
	const migration = readFileSync(join(CLIENT, "prisma/migrations/20261130090000_app_badges/migration.sql"), "utf8");
	expect(readFileSync(join(CLIENT, "prisma/schema.prisma"), "utf8")).toContain('@@map("app_badges")');
	expect(migration).toContain('CREATE TABLE "app_badges"');
	expect(migration).toContain('"app_badges_public_id_key"');
	expect(migration).toContain('"app_badges_database_config_id_app_key"');
	expect(migration).toContain('REFERENCES "databaseconfig"("id") ON DELETE CASCADE');
});

// SHIELD: Command center — its protection status reads heartbeats the way the badge does (is the guard on?), never as decisions.
// SHIELD: inventory — the Agents list reads them only as a sign of life (is the app connected?).
// SHIELD: home posture — Home's telemetry health reads each app's latest heartbeat time, the same sign of life.
it("writes guard heartbeats from the SDK route and reads them only for the badge, the command center's protection status and the Agents list's connection light: no guard decision report, count or detection can see them", () => {
	const { execSync } = jest.requireActual("child_process") as typeof import("child_process");
	const hits = execSync(`grep -rlE "guardHeartbeats|shield360_guard_heartbeats" ${join(CLIENT, "src")} --include=*.ts --include=*.tsx`, { encoding: "utf8" })
		.split("\n")
		.filter(Boolean)
		.map((file) => file.slice(join(CLIENT, "src").length + 1))
		.filter((file) => !file.startsWith("__tests__/"))
		.sort();
	expect(hits).toEqual([
		"app/api/guard/events/route.ts",
		"clickhouse/migrations/create-guard-heartbeats-table-migration.ts",
		"lib/command/protection.ts",
		"lib/platform/agents/connection.ts",
		"lib/platform/collector/schema.ts",
		"lib/platform/collector/tables.ts",
		"lib/security/badges/evidence.ts",
		"lib/security/home-posture/read.ts",
	]);
});
