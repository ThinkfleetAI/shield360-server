import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { advisorySource, type Advisory, type OsvPackage, type VulnCacheStore } from "./osv";
import { SEVERITY_BANDS, type SeverityBand } from "./cvss";

// SHIELD: code security — the tenant-independent cache of OSV answers
// (osv.ts). Two global tables: which advisories affect a package version
// (vuln_package_queries) and the advisories themselves (vuln_advisories).
// Neither holds anything about an organization: a row is a public package
// name and version, or a public advisory. Package rows not checked for
// PRUNE_AFTER_DAYS are removed by pruneVulnCache, advisories no package row
// names any more as well.

export const PRUNE_AFTER_DAYS = 30;
const READ_CHUNK = 1000;
const WRITE_CHUNK = 200;

function chunks<T>(items: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}

type AdvisoryRow = {
	id: string;
	modified: Date;
	published: Date | null;
	withdrawn: Date | null;
	summary: string;
	aliases: string[];
	severity: string;
	cvss: number | null;
	cwe: string[];
	source: string;
	affected: Prisma.JsonValue;
};

function fromRow(row: AdvisoryRow): Advisory {
	const affected = Array.isArray(row.affected) ? (row.affected as Advisory["affected"]) : [];
	return {
		id: row.id,
		modified: row.modified,
		published: row.published,
		withdrawn: row.withdrawn,
		summary: row.summary,
		aliases: row.aliases,
		severity: (SEVERITY_BANDS as readonly string[]).includes(row.severity) ? (row.severity as SeverityBand) : "UNKNOWN",
		cvss: row.cvss,
		cwe: row.cwe,
		source: advisorySource(row.id),
		affected: affected.filter((a) => a && typeof a.name === "string" && typeof a.ecosystem === "string" && Array.isArray(a.fixed)),
	};
}

export const prismaVulnCache: VulnCacheStore = {
	async readQueries(packages: OsvPackage[], since: Date) {
		const out = new Map<string, string[]>();
		const keys = new Set(packages.map((p) => p.key));
		for (const chunk of chunks(packages, READ_CHUNK)) {
			const rows = await prisma.vulnPackageQuery.findMany({
				where: { checkedAt: { gt: since }, name: { in: Array.from(new Set(chunk.map((p) => p.name))) } },
				select: { ecosystem: true, name: true, version: true, advisoryIds: true },
			});
			for (const row of rows) {
				const key = `${row.ecosystem}\u0000${row.name}\u0000${row.version}`;
				if (keys.has(key)) out.set(key, row.advisoryIds);
			}
		}
		return out;
	},

	async writeQueries(rows, at) {
		for (const chunk of chunks(rows, WRITE_CHUNK)) {
			await prisma.$transaction(
				chunk.map(({ pkg, advisoryIds }) =>
					prisma.vulnPackageQuery.upsert({
						where: { ecosystem_name_version: { ecosystem: pkg.ecosystem, name: pkg.name, version: pkg.version } },
						create: { ecosystem: pkg.ecosystem, name: pkg.name, version: pkg.version, advisoryIds, checkedAt: at },
						update: { advisoryIds, checkedAt: at },
					})
				)
			);
		}
	},

	async readAdvisories(ids: string[]) {
		const out = new Map<string, Advisory>();
		for (const chunk of chunks(Array.from(new Set(ids)), READ_CHUNK)) {
			const rows = await prisma.vulnAdvisory.findMany({
				where: { id: { in: chunk } },
				select: { id: true, modified: true, published: true, withdrawn: true, summary: true, aliases: true, severity: true, cvss: true, cwe: true, source: true, affected: true },
			});
			for (const row of rows) out.set(row.id, fromRow(row));
		}
		return out;
	},

	async writeAdvisories(advisories, at) {
		for (const chunk of chunks(advisories, WRITE_CHUNK)) {
			await prisma.$transaction(
				chunk.map((a) => {
					const data = {
						modified: a.modified,
						published: a.published,
						withdrawn: a.withdrawn,
						summary: a.summary,
						aliases: a.aliases,
						severity: a.severity,
						cvss: a.cvss,
						cwe: a.cwe,
						source: a.source,
						affected: a.affected as unknown as Prisma.InputJsonValue,
						fetchedAt: at,
					};
					return prisma.vulnAdvisory.upsert({ where: { id: a.id }, create: { id: a.id, ...data }, update: data });
				})
			);
		}
	},
};

/** Removes package rows not checked for PRUNE_AFTER_DAYS and the advisories no package row names. */
export async function pruneVulnCache(now = new Date()): Promise<{ queries: number; advisories: number }> {
	const cutoff = new Date(now.getTime() - PRUNE_AFTER_DAYS * 86_400_000);
	const queries = await prisma.vulnPackageQuery.deleteMany({ where: { checkedAt: { lt: cutoff } } });
	const advisories = await prisma.$executeRaw`
		DELETE FROM "vuln_advisories" a
		WHERE a."fetched_at" < ${cutoff}
		AND NOT EXISTS (SELECT 1 FROM "vuln_package_queries" q WHERE a."id" = ANY(q."advisory_ids"))`;
	return { queries: queries.count, advisories };
}
