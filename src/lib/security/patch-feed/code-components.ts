import prisma from "@/lib/prisma";
import { codeEcosystem, type PackageRef } from "@/lib/security/code/osv";
import type { RaspEcosystem } from "@/lib/security/rasp/types";
import type { ComponentSighting } from "./exposure";
import { OSV_TO_RASP } from "./osv-normalize";

// SHIELD: virtual patching — the packages code scans found (the code-scan
// SBOM, code_scan_components in Postgres), as Known CVEs sightings and as
// package versions for the advisory import and CVE impact detection.
//
// Each target keeps the components of its latest scan only (code/scans.ts),
// so every row read here is current for its target. Every read is scoped to
// one environment (database config id) and bounded; only package names,
// versions, the app and the scan time are read.

/** At most this many component rows are read for one environment's sightings. */
export const MAX_CODE_COMPONENT_ROWS = 50_000;
/** At most this many distinct package versions are read for one environment's import. */
export const MAX_CODE_PACKAGES = 20_000;

/** The ecosystems advisories are matched in (as osv-normalize.ts names them). */
const ADVISORY_ECOSYSTEMS = new Set<string>(Object.values(OSV_TO_RASP));

/** purl types (package URL spec) as advisory ecosystems; a type not listed has no advisories here. */
const PURL_TO_ADVISORY: Record<string, RaspEcosystem> = {
	npm: "npm",
	pypi: "pypi",
	golang: "go",
	maven: "maven",
	nuget: "nuget",
	cargo: "cargo",
	composer: "packagist",
};

/**
 * The advisory ecosystem of a code-scan component: its purl type when it has
 * one (`pkg:npm/next@16.3.8` is npm whatever lock file listed it), else its
 * lock-file ecosystem (bun, pnpm, yarn → npm; pip, poetry, uv → pypi; cargo
 * → cargo, ...). null when no advisory covers it.
 */
export function advisoryEcosystem(ecosystem: string | null | undefined, purl?: string | null): RaspEcosystem | null {
	const type = /^pkg:([A-Za-z][A-Za-z0-9.+-]*)\//.exec(String(purl || "").trim())?.[1]?.toLowerCase();
	if (type) return PURL_TO_ADVISORY[type] ?? null;
	const code = codeEcosystem(String(ecosystem || ""));
	return code && ADVISORY_ECOSYSTEMS.has(code) ? (code as RaspEcosystem) : null;
}

export type CodeComponentRow = { app: string; name: string; version: string; ecosystem: string; purl: string | null; scan: { createdAt: Date; targetType: string } };

/** Code-scan component rows as sightings: one per app, ecosystem, package and version, first and last seen at the scan times that listed it. */
export function codeSightings(rows: CodeComponentRow[]): ComponentSighting[] {
	const out = new Map<string, ComponentSighting & { first: number; last: number }>();
	for (const r of rows) {
		const ecosystem = advisoryEcosystem(r.ecosystem, r.purl);
		const at = r.scan?.createdAt instanceof Date ? r.scan.createdAt.getTime() : NaN;
		if (!ecosystem || !r.app || !r.name || !r.version || !Number.isFinite(at)) continue;
		// A runtime target is an app's SDK-reported packages; it goes stale like runtime reports.
		const source = r.scan.targetType === "runtime" ? "runtime" : "code_scan";
		const key = `${r.app}\u0000${ecosystem}\u0000${r.name}\u0000${r.version}\u0000${source}`;
		const s = out.get(key);
		if (s) {
			s.first = Math.min(s.first, at);
			s.last = Math.max(s.last, at);
		} else out.set(key, { app: r.app, ecosystem, name: r.name, version: r.version, firstSeen: "", lastSeen: "", source, first: at, last: at });
	}
	return Array.from(out.values()).map(({ first, last, ...s }) => ({ ...s, firstSeen: new Date(first).toISOString(), lastSeen: new Date(last).toISOString() }));
}

/** The environment's code-scan components as sightings (bounded). Throws when they cannot be read. */
export async function readCodeSightings(databaseConfigId: string): Promise<ComponentSighting[]> {
	if (!databaseConfigId) return [];
	const rows = await prisma.codeScanComponent.findMany({
		where: { databaseConfigId },
		select: { app: true, name: true, version: true, ecosystem: true, purl: true, scan: { select: { createdAt: true, targetType: true } } },
		orderBy: [{ app: "asc" }, { name: "asc" }, { id: "asc" }],
		take: MAX_CODE_COMPONENT_ROWS,
	});
	return codeSightings(rows as CodeComponentRow[]);
}

/** Distinct package versions as advisory-ecosystem refs; those no advisory covers are left out. */
export function codePackageRefs(rows: { name: string; version: string; ecosystem: string; purl: string | null }[]): PackageRef[] {
	const out = new Map<string, PackageRef>();
	for (const r of rows) {
		const ecosystem = advisoryEcosystem(r.ecosystem, r.purl);
		if (!ecosystem || !r.name || !r.version) continue;
		const key = `${ecosystem}\u0000${r.name}\u0000${r.version}`;
		if (!out.has(key)) out.set(key, { ecosystem, name: r.name, version: r.version });
	}
	return Array.from(out.values());
}

/** The package versions the environment's code scans found, for the advisory import (bounded, one grouped read). Throws when they cannot be read. */
export async function readCodePackages(databaseConfigId: string): Promise<PackageRef[]> {
	if (!databaseConfigId) return [];
	const rows = await prisma.codeScanComponent.groupBy({
		by: ["ecosystem", "name", "version", "purl"],
		where: { databaseConfigId },
		orderBy: [{ ecosystem: "asc" }, { name: "asc" }, { version: "asc" }, { purl: "asc" }],
		take: MAX_CODE_PACKAGES,
	});
	return codePackageRefs(rows);
}
