#!/usr/bin/env node
// SHIELD: the public demo's live trickle.
//
// Run every minute by the app's scheduler while the demo is on
// (lib/demo/trickle-cron.ts). Writes the minutes since its last run into the
// demo's own ClickHouse database, from the seed's generators (lib/live.js),
// so live traffic, the fleet's "last seen" and the activity feeds look like a
// company at work at any time of day. The nightly reset (seed.js) truncates
// those tables and starts again, so what the trickle adds never outlives a
// day.
//
// Bounded: at most an hour of one-minute slices of catching up per run, and nothing at all when
// the nightly reset has not run for three days (the demo is not maintained,
// so it is not grown). It touches only the demo's ids, with the same checks
// the seed makes. In Postgres it writes only what keeps the demo current: the
// demo machines' "last seen", and (platform-records.js) Edge's heartbeat, the
// uptime checks and the behavior findings every five minutes. It also removes
// any alert the app's scheduled jobs raised in the demo: only seeded alerts stay.
//
// Environment: as for seed.js (DATABASE_URL, INIT_DB_*), plus the app's
// SHIELD360_EDITION and SHIELD360_DEMO_* settings, which say whether the
// demo is on.

const { buildWorld } = require("./lib/world");
const { generateLiveSlice, slicesToFill } = require("./lib/live");
const { demoIds, validateIds } = require("./seed");
const { CHECK_EVERY_MS, refreshLiveRecords, removeUnseededAlerts } = require("./lib/platform-records");

const log = (message) => console.log(`[demo-trickle ${new Date().toISOString()}] ${message}`);

/** Stop growing a demo whose nightly reset has not run for this long. */
const STALE_AFTER_MS = 3 * 24 * 60 * 60 * 1000;
const SLICE_MS = 60 * 1000;
const MAX_SLICES = 60;

/** Whether the deployment offers the demo (lib/demo/config.ts demoEnabled, without TypeScript). */
function demoOn(env) {
	const id = /^[A-Za-z0-9_-]{8,64}$/;
	return env.SHIELD360_EDITION === "cloud" && id.test((env.SHIELD360_DEMO_ORGANISATION_ID || "").trim()) && id.test((env.SHIELD360_DEMO_USER_ID || "").trim());
}

/** What the trickle is about to do, decided from the database's state. Pure. */
function plan({ now, organisationUpdatedAt, lastHeartbeat }) {
	if (!organisationUpdatedAt || now - organisationUpdatedAt.getTime() > STALE_AFTER_MS) return { skip: "the nightly reset has not run for three days" };
	if (!lastHeartbeat) return { skip: "the demo has not been seeded" };
	const lastEnd = Math.ceil(lastHeartbeat / SLICE_MS) * SLICE_MS;
	const slices = slicesToFill(lastEnd, now, SLICE_MS, MAX_SLICES);
	return slices.length ? { slices } : { skip: "nothing new to write yet" };
}

async function main(env = process.env) {
	if (!demoOn(env)) {
		log("The demo is off; nothing to do.");
		return;
	}
	const ids = demoIds(env);
	validateIds(ids);
	const { PrismaClient } = require("@prisma/client");
	const ch = require("./lib/clickhouse");
	const pg = require("./lib/postgres");
	const prisma = new PrismaClient();
	try {
		const { configExists, config } = await pg.assertIdsAreDemo(prisma, ids);
		const database = ch.tenantDatabaseName(ids.projectId);
		if (!configExists || config.database !== database) {
			log("The demo's data source is not set up as the seed leaves it; run the seed first.");
			return;
		}
		// SHIELD: before anything that can decide to skip: a stale demo should not pile up alerts either.
		const removed = await removeUnseededAlerts(prisma, ids);
		if (removed.removed) log(`Removed ${removed.removed} alerts the scheduled jobs raised: ${JSON.stringify(removed.kinds)}`);
		const organisation = await prisma.organisation.findUnique({ where: { id: ids.organisationId }, select: { updatedAt: true } });
		const tenant = ids.databaseConfigId;
		const [latest] = await ch.queryRows(env, database, `SELECT toUnixTimestamp64Milli(max(timestamp)) AS ms, count() AS n FROM shield360_collector_heartbeats WHERE database_config_id = '${tenant}'`);
		const now = Date.now();
		const decided = plan({ now, organisationUpdatedAt: organisation?.updatedAt ?? null, lastHeartbeat: latest && Number(latest.n) > 0 ? Number(latest.ms) : null });
		if (decided.skip) {
			log(`Skipped: ${decided.skip}.`);
			return;
		}

		const world = buildWorld(env.SHIELD360_DEMO_SEED || "northwind");
		const scale = Math.min(Math.max(Number(env.SHIELD360_DEMO_SCALE) || 1, 0.1), 5);
		const today = new Date(now).toISOString().slice(0, 10);
		const [network, machineStates] = await Promise.all([
			ch.queryRows(env, database, `SELECT * FROM shield360_collector_network_observations FINAL WHERE database_config_id = '${tenant}' LIMIT 500`),
			ch.queryRows(env, database, `SELECT * FROM shield360_collector_machine_states FINAL WHERE database_config_id = '${tenant}' AND state = 'active' AND toDate(started_at) = toDate('${today}') LIMIT 500`),
		]);
		const totals = {};
		const seen = new Map();
		for (const slice of decided.slices) {
			const rows = generateLiveSlice(world, { ...slice, tenant, scale, existing: { network, machineStates } });
			const written = await ch.appendRows(env, database, rows);
			for (const [table, n] of Object.entries(written)) totals[table] = (totals[table] || 0) + n;
			for (const hb of rows.shield360_collector_heartbeats) seen.set(hb.host_name, hb.timestamp);
		}
		// The fleet's "last seen" for the machines that just reported, and for
		// the browser extensions on them (they check in while the browser is open).
		const machines = Array.from(seen.keys());
		// Every browser extension, the quiet laptop's included: only its collector stopped.
		const browsers = world.people.map((p) => p.browserHost);
		if (machines.length) {
			await prisma.collectorDevice.updateMany({
				where: { databaseConfigId: tenant, revokedAt: null, OR: [{ kind: "machine", hostname: { in: machines } }, { kind: "browser", hostname: { in: browsers } }] },
				data: { lastSeenAt: new Date(decided.slices[decided.slices.length - 1].to) },
			});
		}
		// SHIELD: every five minutes, whatever the slices were.
		const last = decided.slices[decided.slices.length - 1].to;
		if (Math.floor(last / CHECK_EVERY_MS) > Math.floor(decided.slices[0].from / CHECK_EVERY_MS)) await refreshLiveRecords(prisma, ids, last);
		log(`Wrote ${decided.slices.length} slice(s): ${Object.entries(totals).map(([table, n]) => `${table} ${n}`).join(", ")}`);
	} finally {
		await prisma.$disconnect();
	}
}

if (require.main === module) {
	main().catch((error) => {
		console.error(`[demo-trickle] failed: ${error && error.message ? error.message : error}`);
		process.exitCode = 1;
	});
}

module.exports = { demoOn, plan, STALE_AFTER_MS, SLICE_MS, MAX_SLICES };
