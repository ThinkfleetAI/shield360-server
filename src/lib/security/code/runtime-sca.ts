import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { withLease } from "@/lib/scheduler/lease";
import { consoleLog } from "@/utils/log";
import { dependencyScan, type DependencyPackage } from "./dependency-scan";
import { matchPackages, type OsvClient, type VulnCacheStore } from "./osv";
import { CODE_SCAN_LIMITS } from "./scan-input";
import { saveCodeScan } from "./scans";
import { prismaVulnCache, pruneVulnCache } from "./vuln-cache";

// SHIELD: code security — runtime SCA.
//
// Every SDK reports the packages its process runs (shield360.rasp.component
// records on /api/guard/events, stored in shield360_rasp_components: app,
// ecosystem, name, version). Once a day this reads what each app reported in
// the last LOOKBACK_DAYS, matches it against OSV (osv.ts) and stores the
// result as the app's "runtime" target (target name = the app), so a
// vulnerability shows as loaded at runtime, and an advisory published since
// yesterday appears without anyone scanning again. A match that could not
// finish (OSV unreachable) stores nothing, so the previous result stands.
//
// The components table is shared by every tenant on a connection: the query
// carries the tenant's predicate and is refused without it.

export const LOOKBACK_DAYS = 2;
export const MAX_APPS = 500;
/** Per app: the SDKs send at most 500; the rest is room for several versions. */
export const MAX_COMPONENTS_PER_APP = 2000;
const MAX_ROWS = 200_000;
const LEASE_TTL_MS = 30 * 60 * 1000;
export const RUNTIME_UPLOADER = "runtime-sca";

export function runtimeComponentsQuery(tenantId: string, now: Date): string {
	const since = new Date(now.getTime() - LOOKBACK_DAYS * 86_400_000);
	return `SELECT app, ecosystem, name, version FROM ${COLLECTOR_TABLES.raspComponents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(since)} AND ecosystem != 'runtime'
		GROUP BY app, ecosystem, name, version ORDER BY app, ecosystem, name, version LIMIT ${MAX_ROWS}`;
}

/** What each app reported lately, per app (at most MAX_APPS apps and MAX_COMPONENTS_PER_APP each); null when the table is not there yet. */
export async function readRuntimeComponents(tenantId: string, now = new Date()): Promise<Map<string, DependencyPackage[]> | null> {
	const query = runtimeComponentsQuery(tenantId, now);
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return null;
		throw new Error(typeof err === "string" ? err.slice(0, 200) : "ClickHouse query failed");
	}
	const byApp = new Map<string, DependencyPackage[]>();
	for (const row of (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>) {
		const app = typeof row.app === "string" ? row.app : "";
		const ecosystem = typeof row.ecosystem === "string" ? row.ecosystem : "";
		const name = typeof row.name === "string" ? row.name : "";
		const version = typeof row.version === "string" ? row.version : "";
		if (!app || !ecosystem || !name || !version) continue;
		let list = byApp.get(app);
		if (!list) {
			if (byApp.size >= MAX_APPS) continue;
			list = [];
			byApp.set(app, list);
		}
		if (list.length < MAX_COMPONENTS_PER_APP) list.push({ ecosystem, name, version, direct: false, file: null });
	}
	return byApp;
}

export type RuntimeScaOutcome = { databaseConfigId: string; apps: number; saved: number; incomplete: number; vulnerabilities: number; error?: string };

type Deps = { store?: VulnCacheStore; client?: OsvClient; now?: Date };

/** Matches and stores every app of one environment. */
export async function runRuntimeSca(databaseConfigId: string, deps: Deps = {}): Promise<RuntimeScaOutcome> {
	const now = deps.now ?? new Date();
	const outcome: RuntimeScaOutcome = { databaseConfigId, apps: 0, saved: 0, incomplete: 0, vulnerabilities: 0 };
	const byApp = await readRuntimeComponents(databaseConfigId, now);
	if (!byApp) return outcome;
	for (const [app, packages] of byApp) {
		outcome.apps += 1;
		const result = await matchPackages(packages, { store: deps.store ?? prismaVulnCache, client: deps.client, now });
		if (!result.complete) {
			outcome.incomplete += 1;
			if (result.error) outcome.error = result.error;
			continue;
		}
		const scan = dependencyScan({ app, targetType: "runtime", targetName: app }, packages, result, {
			components: CODE_SCAN_LIMITS.components,
			vulnerabilities: CODE_SCAN_LIMITS.vulnerabilities,
		});
		await saveCodeScan(databaseConfigId, scan, RUNTIME_UPLOADER);
		outcome.saved += 1;
		outcome.vulnerabilities += scan.findings.length;
	}
	return outcome;
}

/** The scheduled run: every project environment whose organization has Security, one after another, on one worker. */
export async function runRuntimeScaForAll(deps: Deps = {}) {
	const leased = await withLease("code-security:runtime-sca", LEASE_TTL_MS, async () => {
		const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true, project: { select: { organisationId: true } } } });
		// SHIELD: product modules — code security is Security's.
		const { moduleJobGate } = await import("@/lib/modules/jobs");
		const gate = moduleJobGate("security");
		const results: RuntimeScaOutcome[] = [];
		let failed = 0;
		for (const config of configs) {
			if (!isValidTenantId(config.id)) continue;
			if (!(await gate.allows(config.project?.organisationId))) continue;
			try {
				results.push(await runRuntimeSca(config.id, deps));
			} catch (err) {
				failed += 1;
				consoleLog(`Runtime SCA failed for ${config.id}: ${err instanceof Error ? err.name : "error"}`);
			}
		}
		const pruned = await pruneVulnCache(deps.now).catch(() => ({ queries: 0, advisories: 0 }));
		return {
			environments: results.length,
			apps: results.reduce((n, r) => n + r.apps, 0),
			saved: results.reduce((n, r) => n + r.saved, 0),
			incomplete: results.reduce((n, r) => n + r.incomplete, 0),
			failed,
			pruned,
			skippedOrganisations: gate.skipped(),
		};
	});
	return leased.ran ? leased.result : { skipped: "A runtime SCA run is already in progress." };
}
