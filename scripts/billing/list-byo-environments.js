#!/usr/bin/env node
// Owner check (Shield360 Cloud): are any environments still on a customer's
// own ClickHouse? Since 2026-11-18 Shield360 Cloud keeps telemetry only in
// Shield360-managed ClickHouse; environments made before then keep working
// (lib/tenancy/byo-clickhouse.ts). This lists them, by organization.
//
//   node scripts/billing/list-byo-environments.js            counts by organization
//   node scripts/billing/list-byo-environments.js --json     the same, as JSON
//   node scripts/billing/list-byo-environments.js --hosts    also each server's host:port
//
// Read-only: one SELECT of database configs (id, name, environment, host,
// port, project's organization). Never reads or prints a username, password
// or query string. Needs DATABASE_URL (the app's Postgres) and the managed
// servers as the app has them: INIT_DB_HOST / INIT_DB_PORT, and FREE_DB_HOST /
// FREE_DB_PORT when there is a free-tier server. Passwords are not needed:
// classification is by host and port only.

const path = require("path");

const args = new Set(process.argv.slice(2));
const asJson = args.has("--json");
const withHosts = args.has("--hosts");

const root = path.join(__dirname, "..", "..");
const load = require("jiti")(__filename, { alias: { "@": path.join(root, "src") }, interopDefault: true });
const { byoConfigs } = load(path.join(root, "src/lib/tenancy/byo-clickhouse.ts"));

// tierForHost only asks whether a managed server is configured; its password is never needed here.
const CONFIGURED = "1";

/** The managed servers by host and port. */
function classifierEnv(env) {
	if (!env.INIT_DB_HOST) {
		console.error("Set INIT_DB_HOST (and INIT_DB_PORT, FREE_DB_HOST, FREE_DB_PORT as deployed) so managed servers can be recognised.");
		process.exit(2);
	}
	return {
		SHIELD360_EDITION: "cloud",
		INIT_DB_HOST: env.INIT_DB_HOST,
		INIT_DB_PORT: env.INIT_DB_PORT,
		INIT_DB_PASSWORD: CONFIGURED,
		FREE_DB_HOST: env.FREE_DB_HOST,
		FREE_DB_PORT: env.FREE_DB_PORT,
		FREE_DB_PASSWORD: env.FREE_DB_HOST ? CONFIGURED : "",
	};
}

/** host:port with any scheme or user info removed. */
function bareServer(host, port) {
	const text = String(host || "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]*@/, "").replace(/\/+$/, "");
	return `${text}:${port}`;
}

async function main() {
	if (!process.env.DATABASE_URL) {
		console.error("Set DATABASE_URL to the app's Postgres.");
		process.exit(2);
	}
	const env = classifierEnv(process.env);
	const { PrismaClient } = require("@prisma/client");
	const prisma = new PrismaClient();
	try {
		const configs = await prisma.databaseConfig.findMany({
			select: {
				id: true,
				name: true,
				environment: true,
				host: true,
				port: true,
				project: { select: { id: true, name: true, organisation: { select: { id: true, name: true, terminatedAt: true } } } },
			},
		});
		const byo = byoConfigs(configs, env);
		const byOrg = new Map();
		for (const c of byo) {
			const org = c.project && c.project.organisation;
			const key = org ? org.id : "(no project)";
			const row = byOrg.get(key) || { organisationId: org ? org.id : null, organisation: org ? org.name : "(no project)", terminated: Boolean(org && org.terminatedAt), environments: [] };
			row.environments.push({
				configId: c.id,
				name: c.name,
				environment: c.environment,
				project: c.project ? c.project.name : null,
				...(withHosts ? { server: bareServer(c.host, c.port) } : {}),
			});
			byOrg.set(key, row);
		}
		const rows = [...byOrg.values()].sort((a, b) => b.environments.length - a.environments.length);
		const summary = { configs: configs.length, byoEnvironments: byo.length, organisations: rows.length };
		if (asJson) {
			console.log(JSON.stringify({ summary, organisations: rows }, null, 2));
			return;
		}
		console.log(`${summary.configs} database configs; ${summary.byoEnvironments} on a customer's own ClickHouse, in ${summary.organisations} organizations.`);
		for (const row of rows) {
			console.log(`\n${row.organisation} (${row.organisationId || "-"})${row.terminated ? " [terminated]" : ""}: ${row.environments.length}`);
			for (const e of row.environments) {
				console.log(`  - ${e.project || "-"} / ${e.name} (${e.environment})${e.server ? `  ${e.server}` : ""}`);
			}
		}
	} finally {
		await prisma.$disconnect();
	}
}

main().catch((error) => {
	console.error(`list-byo-environments failed: ${error && error.message ? error.message : error}`);
	process.exit(1);
});
