import { normalisePackage, type Advisory } from "@/lib/security/rasp/advisories";
import type { OsFamily } from "@/lib/security/os-packages/ecosystems";
import type { RaspEcosystem } from "@/lib/security/rasp/types";
import { compareIn, inRangeIn, osvAffects, osvDisplayRanges, osvFixedFor, type OsvRange } from "./versions";

// SHIELD: virtual patching — the advisories the Known CVEs screen matches:
// the bundled catalog (plus the CVE protection feed) and the public
// advisories imported from OSV.dev (import-run.ts), merged by alias. Pure and
// browser-safe.
//
// OSV often holds one vulnerability under several records (a GHSA and a
// PYSEC for the same CVE), so imported records of one ecosystem whose ids or
// aliases overlap are one entry. An entry that shares an id or alias with a
// bundled advisory of the same ecosystem joins it: the bundled advisory's
// hand-checked ranges and virtual-patch links stay, the imported record adds
// its aliases, references, CVSS and any package the bundled one does not
// list.

/** One imported advisory for one package, as stored (known_cve_advisories). */
export type ImportedAdvisory = {
	id: string;
	aliases: string[];
	/** A language ecosystem, or an OS one with its release ("debian:12", os-packages/ecosystems.ts). */
	ecosystem: RaspEcosystem | `${OsFamily}:${string}`;
	package: string;
	ranges: OsvRange[];
	versions: string[];
	fixed: string[];
	/** critical | high | medium | low | unknown */
	severity: string;
	cvss: number | null;
	summary: string;
	references: string[];
	/** The database OSV took it from (ghsa | pysec | go | rustsec | malicious | osv). */
	source: string;
	/** SHIELD: generic protection — CWE ids ("CWE-89"); absent in rows read before they were kept. */
	cwe?: string[];
	/** SHIELD: CVE function guards — the functions OSV names for this package (guards.ts osvAffectedFunctions); absent in rows read before they were kept. */
	functions?: { module: string; target: string }[];
	modified: string;
};

export type AdvisoryOrigin = "bundled" | "osv";

/** How one package of an entry is matched. */
export type PackageMatcher = { name: string; affects: (version: string) => boolean; fixedFor: (version: string) => string | null };

export type CatalogEntry = {
	/** The advisory as the protections and the screen see it (id, aliases, title, severity, packages, display ranges, references). */
	advisory: Advisory;
	matchers: PackageMatcher[];
	origins: AdvisoryOrigin[];
	/** The imported OSV records behind it, with the database each came from. */
	osv: { id: string; source: string }[];
	cvss: number | null;
};

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info", "unknown"];
const rank = (s: string) => {
	const i = SEVERITY_ORDER.indexOf(s.toLowerCase());
	return i < 0 ? SEVERITY_ORDER.length : i;
};
const up = (s: string) => s.toUpperCase();
const idsOf = (id: string, aliases: string[]) => [id, ...aliases].map(up);
const unique = <T>(items: T[]) => Array.from(new Set(items));

/**
 * SHIELD: virtual patching, OS layer — the CVE id an OS distribution's OSV
 * record is about ("DEBIAN-CVE-2024-2961" → "CVE-2024-2961"); null for any
 * other id. OSV's Debian, Ubuntu and Alpine records name their CVE only in
 * `upstream`, never in `aliases`, so without this an OS exposure could not be
 * linked to an Edge pack, an advisory or KEV and EPSS by its CVE id.
 */
export function upstreamCveOf(id: string): string | null {
	const m = /^(?:DEBIAN|UBUNTU|ALPINE)-(CVE-\d{4}-\d{4,7})$/i.exec(String(id || "").trim());
	return m ? m[1].toUpperCase() : null;
}

/** An id list with the CVE ids its OS records are about added. */
export const withUpstreamCves = (ids: string[]) => unique([...ids, ...ids.map(upstreamCveOf).filter((c): c is string => !!c)]);

/** The matcher for a bundled advisory's package: its half-open ranges, in its ecosystem's version order. */
export function bundledMatcher(advisory: Pick<Advisory, "ecosystem" | "ranges">, name: string): PackageMatcher {
	const eco = advisory.ecosystem;
	return {
		name,
		affects: (v) => advisory.ranges.some((r) => inRangeIn(eco, v, r)),
		fixedFor: (v) => advisory.ranges.find((r) => inRangeIn(eco, v, r))?.[1] ?? null,
	};
}

/** The matcher for one package across imported records: affected when any record says so, the lowest fixed release above it. */
export function importedMatcher(ecosystem: string, name: string, records: ImportedAdvisory[]): PackageMatcher {
	return {
		name,
		affects: (v) => records.some((r) => osvAffects(ecosystem, v, r.ranges, r.versions)),
		fixedFor: (v) => {
			const fixes = records.filter((r) => osvAffects(ecosystem, v, r.ranges, r.versions)).map((r) => osvFixedFor(ecosystem, v, r.ranges));
			return fixes.reduce<string | null>((best, f) => (f === null ? best : best === null || lowerVersion(ecosystem, f, best) ? f : best), null);
		},
	};
}

const lowerVersion = (ecosystem: string, a: string, b: string) => (compareIn(ecosystem, a, b) ?? 0) < 0;

/** Imported records grouped per ecosystem by overlapping ids and aliases. */
export function groupImported(records: ImportedAdvisory[]): ImportedAdvisory[][] {
	const parent = records.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
	const owner = new Map<string, number>();
	records.forEach((r, i) => {
		for (const id of idsOf(r.id, r.aliases)) {
			const key = `${r.ecosystem}\u0000${id}`;
			const j = owner.get(key);
			if (j === undefined) owner.set(key, i);
			else parent[find(i)] = find(j);
		}
	});
	const groups = new Map<number, ImportedAdvisory[]>();
	records.forEach((r, i) => {
		const root = find(i);
		const list = groups.get(root);
		if (list) list.push(r);
		else groups.set(root, [r]);
	});
	return Array.from(groups.values());
}

/** The id an imported-only entry is shown by: a CVE id when it has one, else the GHSA, else its first OSV id. */
export function displayId(group: ImportedAdvisory[]): string {
	const ids = unique(group.flatMap((r) => idsOf(r.id, r.aliases))).sort();
	return ids.find((i) => i.startsWith("CVE-")) ?? ids.find((i) => i.startsWith("GHSA-")) ?? group.map((r) => r.id).sort()[0];
}

function importedMatchers(group: ImportedAdvisory[], skip: Set<string>): PackageMatcher[] {
	const byPackage = new Map<string, ImportedAdvisory[]>();
	for (const r of group) {
		const name = normalisePackage(r.ecosystem, r.package);
		if (skip.has(name)) continue;
		const list = byPackage.get(name);
		if (list) list.push(r);
		else byPackage.set(name, [r]);
	}
	return Array.from(byPackage.entries()).map(([name, records]) => importedMatcher(records[0].ecosystem, name, records));
}

const maxCvss = (group: ImportedAdvisory[]) => group.reduce<number | null>((m, r) => (r.cvss !== null && (m === null || r.cvss > m) ? r.cvss : m), null);
/** SHIELD: generic protection — the CWE ids of an entry: the bundled advisory's and its imported records', upper case, at most 10. */
export const cweOf = (own: string[] | undefined, group: ImportedAdvisory[]) =>
	unique([...(own ?? []), ...group.flatMap((r) => r.cwe ?? [])].map(up).filter((c) => /^CWE-\d{1,5}$/.test(c))).slice(0, 10);
/** SHIELD: CVE function guards — the functions an entry's imported records name, with their package, at most 40. */
const functionsOf = (group: ImportedAdvisory[]) => {
	const out = new Map<string, { package: string; module: string; target: string }>();
	for (const r of group) for (const f of r.functions ?? []) out.set(`${r.package}\u0000${f.module}\u0000${f.target}`, { package: normalisePackage(r.ecosystem, r.package), module: f.module, target: f.target });
	return Array.from(out.values()).slice(0, 40);
};
const osvOf = (group: ImportedAdvisory[]) => unique(group.map((r) => `${r.id}\u0000${r.source}`)).map((k) => ({ id: k.split("\u0000")[0], source: k.split("\u0000")[1] }));

/** Every advisory to match: the bundled ones (with the imported records that share an alias), then the imported-only ones. */
export function catalogEntries(advisories: Advisory[], imported: ImportedAdvisory[]): CatalogEntry[] {
	const groups = groupImported(imported);
	const used = new Set<number>();
	const entries: CatalogEntry[] = advisories.map((advisory) => {
		const ids = new Set(idsOf(advisory.id, advisory.aliases));
		const joined: ImportedAdvisory[] = [];
		groups.forEach((g, i) => {
			if (used.has(i) || g[0].ecosystem !== advisory.ecosystem) return;
			// SHIELD: virtual patching, OS layer — an OS advisory in the feed ("CVE-…", debian:12) joins the DEBIAN-CVE-… records.
			if (g.some((r) => withUpstreamCves(idsOf(r.id, r.aliases)).some((id) => ids.has(id)))) {
				used.add(i);
				joined.push(...g);
			}
		});
		const own = advisory.packages.map((p) => normalisePackage(advisory.ecosystem, p));
		const matchers = [...advisory.packages.map((p) => bundledMatcher(advisory, normalisePackage(advisory.ecosystem, p))), ...importedMatchers(joined, new Set(own))];
		if (!joined.length) return { advisory: { ...advisory, cwe: cweOf(advisory.cwe, []) }, matchers, origins: ["bundled"], osv: [], cvss: null };
		const extraPackages = matchers.slice(advisory.packages.length).map((m) => m.name);
		return {
			advisory: {
				...advisory,
				aliases: unique([...advisory.aliases, ...joined.flatMap((r) => [r.id, ...r.aliases])]).filter((a) => up(a) !== up(advisory.id)).slice(0, 20),
				packages: [...advisory.packages, ...extraPackages],
				references: unique([...advisory.references, ...joined.flatMap((r) => r.references)]).slice(0, 20),
				cwe: cweOf(advisory.cwe, joined),
				...(functionsOf(joined).length ? { functions: functionsOf(joined) } : {}),
			},
			matchers,
			origins: ["bundled", "osv"],
			osv: osvOf(joined),
			cvss: maxCvss(joined),
		};
	});
	groups.forEach((g, i) => {
		if (used.has(i)) return;
		const id = displayId(g);
		const ecosystem = g[0].ecosystem;
		const lead = g.find((r) => r.source === "ghsa" && r.summary) ?? g.find((r) => r.summary) ?? g[0];
		const matchers = importedMatchers(g, new Set());
		entries.push({
			advisory: {
				id,
				// SHIELD: virtual patching, OS layer — with the CVE id an OS record is about, so packs, KEV and EPSS find it.
				aliases: unique(withUpstreamCves(g.flatMap((r) => [r.id, ...r.aliases])))
					.filter((a) => up(a) !== up(id))
					.slice(0, 20),
				// An OS ecosystem ("debian:12") is carried as the advisory's ecosystem: everything
				// downstream compares it as a string and orders versions by it (versions.ts).
				ecosystem: ecosystem as Advisory["ecosystem"],
				packages: matchers.map((m) => m.name),
				severity: g.map((r) => r.severity.toLowerCase()).sort((a, b) => rank(a) - rank(b))[0] || "unknown",
				title: lead.summary || id,
				ranges: unique(g.flatMap((r) => osvDisplayRanges(ecosystem, r.ranges)).map((r) => JSON.stringify(r))).map((s) => JSON.parse(s) as [string, string | null]).slice(0, 50),
				references: unique(g.flatMap((r) => r.references)).slice(0, 20),
				cwe: cweOf(undefined, g),
				...(functionsOf(g).length ? { functions: functionsOf(g) } : {}),
			},
			matchers,
			origins: ["osv"],
			osv: osvOf(g),
			cvss: maxCvss(g),
		});
	});
	return entries;
}
