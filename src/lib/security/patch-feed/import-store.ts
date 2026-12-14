import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import type { PackageRef } from "@/lib/security/code/osv";
import { prismaVulnCache } from "@/lib/security/code/vuln-cache";
import { isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import { readCodePackages } from "./code-components";
import type { CveSignal } from "./exposure";
import type { ImportedAdvisory } from "./imported";
import type { MsfSignal } from "./metasploit";
import { IMPORT_LOOKBACK_DAYS, MAX_ENVIRONMENTS, type ImportStore } from "./import-run";
import { OSV_TO_RASP } from "./osv-normalize";
import type { OsvRange } from "./versions";

// SHIELD: virtual patching — where the advisory import (import-run.ts) and
// the Known CVEs reads (exposure-read.ts) keep public advisory data:
// Postgres, three global tables (known_cve_advisories, known_cve_signals,
// known_cve_import_runs). None holds anything about a tenant. The one
// tenant read is the reported packages, from the shared components table,
// with the tenant's predicate (refused without it) and a LIMIT.

export const MAX_COMPONENT_ROWS = 20_000;
export const MAX_IMPORTED_PACKAGES = 20_000;
export const MAX_IMPORTED_ROWS = 5000;
export const MAX_SIGNAL_ROWS = 5000;
export const MAX_HELD_CVES = 20_000;
const CHUNK = 1000;
const WRITE_CHUNK = 50;

function chunks<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

const ECOSYSTEMS = Object.values(OSV_TO_RASP);

/** SHIELD: generic protection — rows the CWE migration stamped with the epoch (written before CWE ids were kept): not held, so fetched again. */
export const needsRefetch = (importedAt: Date) => importedAt.getTime() < Date.UTC(2000, 0, 1);
/** SHIELD: OS package inventory — the OS ecosystems with their release ("debian:12", "ubuntu:24.04", "alpine:v3.24"; os-packages/ecosystems.ts), as a ClickHouse re2 pattern. */
export const OS_ECOSYSTEM_PATTERN = "^(debian:[0-9]{1,2}|ubuntu:[0-9]{2}[.][0-9]{2}|alpine:v[0-9]{1,2}[.][0-9]{1,2})$";

/** The package versions one environment reported in the import window: distinct, no FINAL (GROUP BY dedupes), bounded. */
export function importComponentsQuery(tenantId: string, now: Date): string {
	const since = new Date(now.getTime() - IMPORT_LOOKBACK_DAYS * 86_400_000);
	return `SELECT ecosystem, name, version FROM ${COLLECTOR_TABLES.raspComponents}
		WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(since)} AND seen_at <= ${ch(now)} AND (ecosystem IN (${ECOSYSTEMS.map((e) => `'${e}'`).join(", ")}) OR match(ecosystem, '${OS_ECOSYSTEM_PATTERN}'))
		GROUP BY ecosystem, name, version ORDER BY ecosystem, name, version LIMIT ${MAX_COMPONENT_ROWS}`;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export const prismaImportStore: ImportStore = {
	async environments() {
		const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true, project: { select: { organisationId: true } } }, take: MAX_ENVIRONMENTS });
		// SHIELD: product modules — Known CVEs is Security's.
		const { moduleJobGate } = await import("@/lib/modules/jobs");
		const gate = moduleJobGate("security");
		const out: string[] = [];
		for (const c of configs) {
			if (isValidTenantId(c.id) && (await gate.allows(c.project?.organisationId))) out.push(c.id);
		}
		return out;
	},

	async readComponents(tenantId: string, now: Date): Promise<PackageRef[]> {
		const query = importComponentsQuery(tenantId, now);
		if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error("ClickHouse query failed");
		}
		return ((Array.isArray(data) ? data : []) as Record<string, unknown>[])
			.map((r) => ({ ecosystem: str(r.ecosystem), name: str(r.name), version: str(r.version) }))
			.filter((r) => r.ecosystem && r.name && r.version);
	},

	async readCodeComponents(tenantId: string): Promise<PackageRef[]> {
		if (!isValidTenantId(tenantId)) return [];
		return readCodePackages(tenantId);
	},

	queries: prismaVulnCache,

	async storedModified(ids: string[]) {
		const out = new Map<string, Date>();
		for (const chunk of chunks(Array.from(new Set(ids)), CHUNK)) {
			const rows = await prisma.knownCveAdvisory.findMany({ where: { advisoryId: { in: chunk } }, select: { advisoryId: true, modified: true, importedAt: true } });
			for (const r of rows) {
				// SHIELD: generic protection — a row written before CWE ids were kept is fetched again.
				if (needsRefetch(r.importedAt)) continue;
				const at = out.get(r.advisoryId);
				if (!at || r.modified > at) out.set(r.advisoryId, r.modified);
			}
		}
		return out;
	},

	async writeRecords(records, at) {
		for (const chunk of chunks(records, WRITE_CHUNK)) {
			await prisma.$transaction([
				prisma.knownCveAdvisory.deleteMany({ where: { advisoryId: { in: chunk.map((r) => r.id) } } }),
				prisma.knownCveAdvisory.createMany({
					data: chunk
						.filter((r) => !r.withdrawn)
						.flatMap((r) =>
							r.advisories.map((a) => ({
								advisoryId: a.id,
								ecosystem: a.ecosystem,
								package: a.package,
								aliases: a.aliases,
								ranges: a.ranges as unknown as Prisma.InputJsonValue,
								versions: a.versions,
								fixed: a.fixed,
								severity: a.severity,
								cvss: a.cvss,
								summary: a.summary,
								references: a.references,
								source: a.source,
								cwe: a.cwe ?? [],
								// SHIELD: CVE function guards.
								functions: (a.functions ?? []) as unknown as Prisma.InputJsonValue,
								modified: new Date(a.modified),
								importedAt: at,
							}))
						),
					skipDuplicates: true,
				}),
			]);
		}
	},

	async heldCves() {
		const rows = await prisma.$queryRaw<{ cve: string }[]>`
			SELECT DISTINCT cve FROM (
				SELECT unnest("aliases") AS cve FROM "known_cve_advisories"
				UNION SELECT "advisory_id" AS cve FROM "known_cve_advisories"
			) ids WHERE cve LIKE 'CVE-%' LIMIT ${MAX_HELD_CVES}`;
		return rows.map((r) => r.cve);
	},

	async writeSignals(rows, at) {
		for (const chunk of chunks(rows, 200)) {
			await prisma.$transaction(
				chunk.map((r) => {
					const data = {
						...(r.kev ? { kev: r.kev.listed, kevDateAdded: r.kev.dateAdded ? new Date(`${r.kev.dateAdded}T00:00:00Z`) : null } : {}),
						...(r.epss ? { epss: r.epss.epss, epssPercentile: r.epss.percentile, epssDate: r.epss.date ? new Date(`${r.epss.date}T00:00:00Z`) : null } : {}),
						// SHIELD: Metasploit modules — only after a good read; null clears a CVE no module references any more.
						...(r.msf !== undefined ? msfColumns(r.msf) : {}),
						updatedAt: at,
					};
					return prisma.knownCveSignal.upsert({ where: { cve: r.cve }, create: { cve: r.cve, ...data }, update: data });
				})
			);
		}
	},

	async startRun(at) {
		const row = await prisma.knownCveImportRun.create({ data: { startedAt: at, status: "running" }, select: { id: true } });
		return row.id;
	},

	async finishRun(id, summary, at) {
		await prisma.knownCveImportRun.update({
			where: { id },
			data: { finishedAt: at, status: summary.status, packages: summary.packages, queried: summary.queried, advisories: summary.advisories, signals: summary.signals, error: summary.error ?? null },
		});
		// Keep the last 90 runs.
		const old = await prisma.knownCveImportRun.findMany({ orderBy: { startedAt: "desc" }, skip: 90, take: 500, select: { id: true } });
		if (old.length) await prisma.knownCveImportRun.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
	},
};

// ------------------------------------------------------------------ reads

/** Every package the import holds advisories for (ecosystem and normalized name), bounded. */
export async function readImportedPackages(): Promise<{ ecosystem: string; package: string }[]> {
	return prisma.knownCveAdvisory.findMany({ distinct: ["ecosystem", "package"], select: { ecosystem: true, package: true }, take: MAX_IMPORTED_PACKAGES });
}

const VALID_ECOSYSTEMS = new Set<string>(ECOSYSTEMS);

/** The imported advisories for these packages (normalized names), bounded. */
export async function readImportedFor(packages: { ecosystem: string; package: string }[]): Promise<ImportedAdvisory[]> {
	const names = Array.from(new Set(packages.map((p) => p.package)));
	if (!names.length) return [];
	const wanted = new Set(packages.map((p) => `${p.ecosystem}\u0000${p.package}`));
	const out: ImportedAdvisory[] = [];
	for (const chunk of chunks(names, CHUNK)) {
		if (out.length >= MAX_IMPORTED_ROWS) break;
		const rows = await prisma.knownCveAdvisory.findMany({
			where: { package: { in: chunk } },
			select: { advisoryId: true, ecosystem: true, package: true, aliases: true, ranges: true, versions: true, fixed: true, severity: true, cvss: true, summary: true, references: true, source: true, cwe: true, functions: true, modified: true },
			orderBy: [{ advisoryId: "asc" }],
			take: MAX_IMPORTED_ROWS - out.length,
		});
		for (const r of rows) {
			// SHIELD: OS package inventory — OS advisories ("debian:12") are matched too.
			if ((!VALID_ECOSYSTEMS.has(r.ecosystem) && !isOsEcosystem(r.ecosystem)) || !wanted.has(`${r.ecosystem}\u0000${r.package}`)) continue;
			out.push({
				id: r.advisoryId,
				aliases: r.aliases,
				ecosystem: r.ecosystem as ImportedAdvisory["ecosystem"],
				package: r.package,
				ranges: Array.isArray(r.ranges) ? (r.ranges as unknown as OsvRange[]).filter((x) => x && Array.isArray(x.events)) : [],
				versions: r.versions,
				fixed: r.fixed,
				severity: r.severity,
				cvss: r.cvss,
				summary: r.summary,
				references: r.references,
				source: r.source,
				cwe: r.cwe ?? [],
				...storedFunctions(r.functions),
				modified: r.modified.toISOString(),
			});
		}
	}
	return out;
}

/** SHIELD: CVE function guards — the stored functions, checked again (the column is JSON); none when unreadable. */
export function storedFunctions(raw: unknown): { functions?: { module: string; target: string }[] } {
	if (!Array.isArray(raw)) return {};
	const out = raw
		.filter((f): f is { module: string; target: string } => !!f && typeof f === "object" && typeof (f as { module?: unknown }).module === "string" && typeof (f as { target?: unknown }).target === "string")
		.filter((f) => f.module.length <= 200 && f.target.length <= 200)
		.slice(0, 20)
		.map((f) => ({ module: f.module, target: f.target }));
	return out.length ? { functions: out } : {};
}

/** SHIELD: the stored Metasploit columns for one CVE (null clears them). */
export function msfColumns(msf: MsfSignal | null) {
	return msf
		? { msfModules: msf.modules, msfBestRank: msf.bestRank, msfNoLogin: msf.noLogin, msfLatest: msf.latest ? new Date(`${msf.latest}T00:00:00Z`) : null, msfNames: msf.names }
		: { msfModules: 0, msfBestRank: null, msfNoLogin: false, msfLatest: null, msfNames: [] };
}

/** SHIELD: the Metasploit signal from a stored row; null when no module references the CVE (or the row predates the columns). */
export function msfFromRow(r: { msfModules?: number | null; msfBestRank?: number | null; msfNoLogin?: boolean | null; msfLatest?: Date | null; msfNames?: string[] | null }): MsfSignal | null {
	if (!r.msfModules || r.msfModules <= 0) return null;
	return { modules: r.msfModules, bestRank: r.msfBestRank ?? null, noLogin: !!r.msfNoLogin, latest: r.msfLatest ? r.msfLatest.toISOString().slice(0, 10) : null, names: Array.isArray(r.msfNames) ? r.msfNames : [] };
}

/** KEV, EPSS and Metasploit modules for these CVE ids, keyed upper case. */
export async function readSignals(cves: string[]): Promise<Record<string, CveSignal>> {
	const ids = Array.from(new Set(cves.map((c) => c.toUpperCase()).filter((c) => c.startsWith("CVE-")))).slice(0, MAX_SIGNAL_ROWS);
	const out: Record<string, CveSignal> = {};
	for (const chunk of chunks(ids, CHUNK)) {
		const rows = await prisma.knownCveSignal.findMany({ where: { cve: { in: chunk } }, select: { cve: true, kev: true, kevDateAdded: true, epss: true, epssPercentile: true, msfModules: true, msfBestRank: true, msfNoLogin: true, msfLatest: true, msfNames: true } });
		for (const r of rows) out[r.cve] = { kev: r.kev, kevDateAdded: r.kevDateAdded ? r.kevDateAdded.toISOString().slice(0, 10) : null, epss: r.epss, epssPercentile: r.epssPercentile, msf: msfFromRow(r) };
	}
	return out;
}

export type ImportStatus = { startedAt: string; finishedAt: string | null; status: string; held: number } | null;

/** The latest finished import run and how many advisory rows are held; null when it has never run. */
export async function latestImportRun(): Promise<ImportStatus> {
	const row = await prisma.knownCveImportRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: "desc" }, select: { startedAt: true, finishedAt: true, status: true } });
	if (!row) return null;
	const held = await prisma.knownCveAdvisory.count();
	return { startedAt: row.startedAt.toISOString(), finishedAt: row.finishedAt?.toISOString() ?? null, status: row.status, held };
}
