#!/usr/bin/env node
// Seeds (or resets) the public demo: Northwind Demo Co, a fictional company,
// with every Shield360 screen populated from synthetic data.
//
// Run inside the app's container (it needs Prisma, the ClickHouse admin
// credentials the app provisions tenants with, and the app itself to run the
// ClickHouse migrations):
//
//   API_URL=http://127.0.0.1:3000 node scripts/demo/seed.js
//
// Environment:
//   DATABASE_URL                    Postgres (as for the app)
//   INIT_DB_HOST/PORT/USERNAME/PASSWORD  ClickHouse admin (as for provisioning)
//   API_URL                         the running app, for its migrations
//   CRON_JOB_SECRET                 the app's cron secret
//   SHIELD360_VAULT_ENCRYPTION_KEY or NEXTAUTH_SECRET  the app's key; the data source password is stored encrypted with it
//   SHIELD360_DEMO_ORGANISATION_ID  default demo_org_northwind
//   SHIELD360_DEMO_USER_ID          default demo_user_northwind
//   SHIELD360_DEMO_ORGANISATION_SLUG  default northwind-demo-<hash of the organisation id>
//   SHIELD360_DEMO_SEED             default "northwind" — same seed, same data
//   SHIELD360_DEMO_DAYS             default 28 (traces keep 30 days)
//   SHIELD360_DEMO_SCALE            default 1 — multiplies event volumes
//   --dry-run                       generate and summarise; write nothing
//
// Idempotent: a re-run deletes the demo's records and telemetry and writes
// them again with timestamps relative to now. Run it nightly so the charts
// stay current and anything a visitor's session left behind is cleared.

const { createHash } = require("crypto");
const { buildWorld } = require("./lib/world");
const { generateTelemetry, priceRows } = require("./lib/telemetry");
// SHIELD: the command center's named apps — their runtime protection and guard reports.
const { buildAppProtectionTelemetry } = require("./lib/app-protection");
// SHIELD: the cluster and its requests; Edge, Tetragon and sandboxes; feedback, MCP discovery and the rest.
const { buildInfraTelemetry } = require("./lib/infra");
const { runtimeSecurityTelemetry } = require("./lib/runtime-security");
const { observabilityTelemetry } = require("./lib/observability");
// SHIELD: rule hits (Edge bots, browser check, prompt injection, the imported RASP rule) and an AWS account's CloudWatch series.
const { securityOpsTelemetry } = require("./lib/security-ops");

const log = (message) => console.log(`[demo-seed ${new Date().toISOString()}] ${message}`);

/** A slug nobody picks by accident: tied to the organisation id. */
function defaultSlug(organisationId) {
	return `northwind-demo-${createHash("sha256").update(organisationId).digest("hex").slice(0, 10)}`;
}

function demoIds(env) {
	const organisationId = env.SHIELD360_DEMO_ORGANISATION_ID || "demo_org_northwind";
	return {
		organisationId,
		organisationSlug: env.SHIELD360_DEMO_ORGANISATION_SLUG || defaultSlug(organisationId),
		userId: env.SHIELD360_DEMO_USER_ID || "demo_user_northwind",
		projectId: env.SHIELD360_DEMO_PROJECT_ID || "demo_proj_northwind",
		databaseConfigId: env.SHIELD360_DEMO_DATABASE_CONFIG_ID || "demo_cfg_northwind",
		// A reserved domain (RFC 2606): no mailbox, and no identity provider can verify it.
		userEmail: "visitor@demo.shield360.invalid",
		// Owner, so every screen (settings included) is visible. The demo is
		// read-only on the server whatever the role says.
		role: env.SHIELD360_DEMO_ROLE === "admin" ? "admin" : "owner",
	};
}

function validateIds(ids) {
	for (const [name, value] of Object.entries(ids)) {
		if (["userEmail", "role"].includes(name)) continue;
		if (name === "organisationSlug") {
			if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(value)) throw new Error(`organisationSlug "${value}" must be 3-64 lowercase letters, digits or -`);
			continue;
		}
		if (!/^[A-Za-z0-9_-]{8,64}$/.test(value)) throw new Error(`${name} "${value}" must be 8-64 letters, digits, - or _`);
	}
}

/**
 * SHIELD: everything since the seed's first version that shares a table or
 * needs one of its own: spans join otel_traces, logs join otel_logs, and every
 * table in the map is emptied and refilled by the loader.
 */
function addRuntimeTelemetry(telemetry, world, options) {
	// The cluster, the server outside it, their requests and logs, and the AWS bill (infra.js).
	const { infraSpans, awsBill, ...infra } = buildInfraTelemetry(world, options);
	Object.assign(telemetry, infra);
	telemetry.shield360_vendor_costs_v2 = telemetry.shield360_vendor_costs_v2.concat(awsBill);
	const runtime = runtimeSecurityTelemetry(world, options);
	telemetry.otel_traces = telemetry.otel_traces.concat(infraSpans, runtime.spans);
	telemetry.otel_logs = telemetry.otel_logs.concat(runtime.logs);
	const service = observabilityTelemetry(world, options);
	telemetry.shield360_feedback = service.feedback;
	telemetry.shield360_collector_ai_software = service.discovered;
	telemetry.shield360_ai_interactions = service.interactions;
	telemetry.shield360_prompts = service.prompts;
	telemetry.shield360_prompt_versions = service.versions;
	telemetry.shield360_contexts = service.contexts;
	const ops = securityOpsTelemetry(world, options);
	telemetry.otel_traces = telemetry.otel_traces.concat(ops.spans);
	telemetry.shield360_rasp_events = (telemetry.shield360_rasp_events || []).concat(ops.raspEvents);
	telemetry.otel_metrics_gauge = (telemetry.otel_metrics_gauge || []).concat(ops.gauge);
}

async function main() {
	const env = process.env;
	const dryRun = process.argv.includes("--dry-run");
	const ids = demoIds(env);
	validateIds(ids);
	const seed = env.SHIELD360_DEMO_SEED || "northwind";
	const days = Math.min(Math.max(Number(env.SHIELD360_DEMO_DAYS) || 28, 7), 30);
	const scale = Math.min(Math.max(Number(env.SHIELD360_DEMO_SCALE) || 1, 0.1), 5);
	// Whole minutes, so two runs a few seconds apart produce the same rows.
	const now = Math.floor(Date.now() / 60000) * 60000;

	const world = buildWorld(seed);
	const telemetry = generateTelemetry(world, { now, days, tenant: ids.databaseConfigId, scale, projectId: ids.projectId });
	Object.assign(telemetry, buildAppProtectionTelemetry(world, { now, days, tenant: ids.databaseConfigId }));
	addRuntimeTelemetry(telemetry, world, { now, days, tenant: ids.databaseConfigId });
	const { buildRecords } = require("./lib/postgres");
	// The past evidence package names the deployment's signing key, as a real one would, only when one is configured.
	const signerKeyId = env.SHIELD360_EVIDENCE_SIGNING_KEY && /^[A-Za-z0-9._-]{1,64}$/.test(env.SHIELD360_EVIDENCE_SIGNING_KEY_ID || "") ? env.SHIELD360_EVIDENCE_SIGNING_KEY_ID : null;
	// SHIELD: the night's telemetry, so the seeded security cases link to its own events.
	const records = buildRecords(world, ids, now, { signerKeyId, telemetry, env });

	log(`World: ${world.company.name}, ${world.people.length} people, ${days} days, seed "${seed}"`);
	for (const [table, rows] of Object.entries(telemetry)) log(`  ${table}: ${rows.length} rows`);
	if (dryRun) {
		log("Dry run: nothing written.");
		return;
	}

	const { PrismaClient } = require("@prisma/client");
	const ch = require("./lib/clickhouse");
	const pg = require("./lib/postgres");
	const { removeUnseededAlerts } = require("./lib/platform-records");
	const prisma = new PrismaClient();
	try {
		const { configExists, config } = await pg.assertIdsAreDemo(prisma, ids);
		const expectedDatabase = ch.tenantDatabaseName(ids.projectId);
		if (configExists && config.database !== expectedDatabase) {
			throw new Error(`The demo config points at ${config.database}, not ${expectedDatabase}; refusing to truncate it`);
		}

		log("Creating the demo's ClickHouse database if needed…");
		const credentials = await ch.ensureTenantDatabase(env, ids.projectId, { hasConfig: configExists });

		log("Writing the demo organization, user, project and data source…");
		await pg.upsertCore(prisma, world, ids, credentials, ch.adminSettings(env));

		log("Running the app's ClickHouse migrations…");
		await ch.runAppMigrations(env, log);
		await ch.waitForTables(env, credentials.database, ["otel_traces", "shield360_collector_usage", "shield360_guard_events"], log);

		await ch.ensureLazyTables(env, credentials.database);
		// SHIELD: agent data gateway — the Northwind business tables, in the demo's own database only.
		const northwind = require("./lib/data-gateway");
		await ch.ensureTables(env, credentials.database, northwind.NORTHWIND_DDL);
		Object.assign(telemetry, northwind.buildNorthwindRows(seed, now));

		log("Loading telemetry…");
		await ch.ensurePrices(env, credentials.database, priceRows(world), log);
		const summary = await ch.loadTelemetry(env, credentials.database, telemetry, log);
		for (const [table, count] of Object.entries(summary)) log(`  ${table}: ${count}`);

		log("Resetting governance records…");
		await pg.resetRecords(prisma, ids, records);

		// The budgets were just recreated with no measurement; the hourly budgets
		// job measures them (every enabled budget, safe to run twice), so run it
		// now rather than show "no data" until the next hour.
		await ch.runAppJob(env, "/api/budgets/cron", log);
		// The risks entered under the scan's keys carry no evidence until the
		// hourly risk scan refreshes them (safe to run twice): run it now too.
		await ch.runAppJob(env, "/api/governance/risks/cron", log);
		// SHIELD: every inventory record was just recreated with no lifecycle, so
		// each asset read "Not checked yet" until the hourly inventory scan. The
		// scan registers nothing new here (every asset the telemetry produces has
		// a record) and is safe to run twice: run it now.
		await ch.runAppJob(env, "/api/governance/inventory/cron", log);
		// SHIELD: those jobs alert on a world they just saw for the first time;
		// the demo's alerts are the seeded ones (the trickle keeps it so).
		const removed = await removeUnseededAlerts(prisma, ids);
		log(`Removed ${removed.removed} alerts the jobs raised: ${JSON.stringify(removed.kinds)}`);

		log("Done. Set these on the app (cloud edition) to enable /demo:");
		console.log(`SHIELD360_DEMO_ORGANISATION_ID=${ids.organisationId}`);
		console.log(`SHIELD360_DEMO_USER_ID=${ids.userId}`);
	} finally {
		await prisma.$disconnect();
	}
}

if (require.main === module) {
	main().catch((error) => {
		console.error(`[demo-seed] failed: ${error && error.message ? error.message : error}`);
		process.exitCode = 1;
	});
}

module.exports = { demoIds, validateIds, addRuntimeTelemetry };
