import { compareOsVersions, isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import { compareVersions } from "@/lib/security/rasp/advisories";

// SHIELD: virtual patching — version order per package ecosystem, and OSV's
// affected-range evaluation, for the Known CVEs exposure matching. Pure and
// browser-safe.
//
// The generic compareVersions (rasp/advisories.ts) is right for the plain
// "1.2.3" and "1.2.3-rc.1" versions the bundled catalog uses; the imported
// OSV data needs each ecosystem's own rules:
//   - npm, crates.io, Go: SemVer 2.0 (pre-release identifiers compared field
//     by field). Go's leading "v" and "+incompatible" are ignored, and Go
//     pseudo-versions (v0.0.0-20210101000000-abcdef123456,
//     v1.2.4-0.20210101000000-abcdef123456) are pre-releases whose timestamp
//     orders them, as Go itself orders them.
//   - PyPI: PEP 440 (epoch, release, a/b/rc, post, dev, local; the spellings
//     PEP 440 normalizes: alpha, beta, c, pre, preview, rev, r, "-" and "_").
//   - Maven: ComparableVersion, simplified: numbers and qualifiers split at
//     ".", "-" and digit/letter changes; alpha < beta < milestone < rc <
//     snapshot < release (ga, final, "") < sp < other qualifiers; trailing
//     zeros do not count.
//   - NuGet: NuGet's SemVer (up to four numeric parts, "1.0" = "1.0.0.0",
//     pre-release labels compared case-insensitively, metadata ignored).
//   - Packagist: Composer's order (numbers, then dev < alpha < beta < RC <
//     stable < patch).
//   - OS packages ("debian:12", "ubuntu:24.04", "alpine:v3.24"): dpkg's and
//     apk-tools' orders (os-packages/ecosystems.ts), with no generic fallback:
//     an OS version read the wrong way would match the wrong advisories.
// A version an ecosystem's rules cannot read falls back to the generic order;
// null only when neither can read it, so it is never matched.

const cmp = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------- SemVer

type Sem = { core: number[]; pre: string[] };

function parseSem(version: string, coreParts: number): Sem | null {
	const v = version.trim().replace(/^v/i, "").replace(/\+.*$/, "");
	const m = /^(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?$/.exec(v);
	if (!m) return null;
	const core = m[1].split(".").map(Number);
	if (core.length > coreParts || core.some((n) => !Number.isSafeInteger(n))) return null;
	while (core.length < coreParts) core.push(0);
	return { core, pre: m[2] ? m[2].split(".") : [] };
}

function comparePre(a: string[], b: string[], fold: boolean): number {
	if (!a.length || !b.length) return a.length === b.length ? 0 : a.length ? -1 : 1;
	for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
		if (i >= a.length) return -1;
		if (i >= b.length) return 1;
		const x = fold ? a[i].toLowerCase() : a[i];
		const y = fold ? b[i].toLowerCase() : b[i];
		const xn = /^\d+$/.test(x);
		const yn = /^\d+$/.test(y);
		if (xn && yn) {
			const d = cmp(Number(x), Number(y));
			if (d) return d;
		} else if (xn !== yn) return xn ? -1 : 1;
		else if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

function compareSemWith(a: string, b: string, coreParts: number, fold: boolean): number | null {
	const x = parseSem(a, coreParts);
	const y = parseSem(b, coreParts);
	if (!x || !y) return null;
	for (let i = 0; i < coreParts; i += 1) {
		const d = cmp(x.core[i], y.core[i]);
		if (d) return d;
	}
	return comparePre(x.pre, y.pre, fold);
}

/** SemVer 2.0 order (npm, crates.io, Go); a leading "v" and build metadata are ignored. */
export const compareSemver = (a: string, b: string) => compareSemWith(a, b, 3, false);

/** NuGet order: up to four numeric parts, case-insensitive pre-release labels. */
export const compareNuget = (a: string, b: string) => compareSemWith(a, b, 4, true);

// ---------------------------------------------------------------- PEP 440

type Pep = { epoch: number; release: number[]; pre: [number, number] | null; post: number | null; dev: number | null; local: (number | string)[] };

const PEP440 =
	/^v?(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|b|c|rc|alpha|beta|pre|preview)[-_.]?(\d+)?)?(?:-(\d+)|[-_.]?(post|rev|r)[-_.]?(\d+)?)?(?:[-_.]?(dev)[-_.]?(\d+)?)?(?:\+([a-z0-9]+(?:[-_.][a-z0-9]+)*))?$/;

const PRE_RANK: Record<string, number> = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };

export function parsePep440(version: string): Pep | null {
	const m = PEP440.exec(version.trim().toLowerCase());
	if (!m) return null;
	const release = m[2].split(".").map(Number);
	if (release.some((n) => !Number.isSafeInteger(n))) return null;
	while (release.length > 1 && release[release.length - 1] === 0) release.pop();
	return {
		epoch: m[1] ? Number(m[1]) : 0,
		release,
		pre: m[3] ? [PRE_RANK[m[3]], m[4] ? Number(m[4]) : 0] : null,
		post: m[5] !== undefined ? Number(m[5]) : m[6] ? (m[7] ? Number(m[7]) : 0) : null,
		dev: m[8] ? (m[9] ? Number(m[9]) : 0) : null,
		local: m[10] ? m[10].split(/[-_.]/).map((s) => (/^\d+$/.test(s) ? Number(s) : s)) : [],
	};
}

/** PEP 440 order, as `packaging` sorts versions. */
export function comparePep440(a: string, b: string): number | null {
	const x = parsePep440(a);
	const y = parsePep440(b);
	if (!x || !y) return null;
	let d = cmp(x.epoch, y.epoch);
	if (d) return d;
	for (let i = 0; i < Math.max(x.release.length, y.release.length); i += 1) {
		d = cmp(x.release[i] ?? 0, y.release[i] ?? 0);
		if (d) return d;
	}
	// A dev release of a final (1.0.dev1) sorts before its pre-releases; a final after them.
	const preKey = (p: Pep): [number, number] => (p.pre ? p.pre : p.post === null && p.dev !== null ? [-Infinity, 0] : [Infinity, 0]);
	const [xp, yp] = [preKey(x), preKey(y)];
	d = cmp(xp[0], yp[0]) || cmp(xp[1], yp[1]);
	if (d) return d;
	d = cmp(x.post ?? -Infinity, y.post ?? -Infinity);
	if (d) return d;
	d = cmp(x.dev ?? Infinity, y.dev ?? Infinity);
	if (d) return d;
	if (!x.local.length || !y.local.length) return cmp(x.local.length, y.local.length);
	for (let i = 0; i < Math.max(x.local.length, y.local.length); i += 1) {
		if (i >= x.local.length) return -1;
		if (i >= y.local.length) return 1;
		const [p, q] = [x.local[i], y.local[i]];
		if (typeof p === "number" && typeof q === "number") d = cmp(p, q);
		else if (typeof p === "number") d = 1;
		else if (typeof q === "number") d = -1;
		else d = p < q ? -1 : p > q ? 1 : 0;
		if (d) return d;
	}
	return 0;
}

// ---------------------------------------------------------------- Maven

const MAVEN_QUALIFIERS: Record<string, number> = { alpha: 0, beta: 1, milestone: 2, rc: 3, snapshot: 4, "": 5, sp: 6 };
const MAVEN_ALIASES: Record<string, string> = { a: "alpha", b: "beta", m: "milestone", cr: "rc", ga: "", final: "", release: "" };

function mavenTokens(version: string): (number | string)[] | null {
	const v = version.trim().toLowerCase();
	if (!/^[0-9a-z][0-9a-z.+_-]*$/.test(v)) return null;
	const raw = v.split(/[.\-_+]|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/).filter((t) => t !== "");
	const out: (number | string)[] = [];
	raw.forEach((t, i) => {
		if (/^\d+$/.test(t)) out.push(Number(t));
		else {
			// "a1", "b2", "m3" are alpha/beta/milestone only when a number follows.
			const next = raw[i + 1];
			const alias = MAVEN_ALIASES[t];
			out.push(alias !== undefined && (t.length > 1 || (next !== undefined && /^\d+$/.test(next))) ? alias : t);
		}
	});
	// Trailing zeros and release qualifiers do not count: 1.0 = 1 = 1.0.0 = 1-ga.
	while (out.length > 1 && (out[out.length - 1] === 0 || out[out.length - 1] === "")) out.pop();
	return out;
}

const mavenQualifier = (q: string) => (q in MAVEN_QUALIFIERS ? [MAVEN_QUALIFIERS[q], ""] : [7, q]) as [number, string];

/** Maven's ComparableVersion order, simplified (see the header). */
export function compareMaven(a: string, b: string): number | null {
	const x = mavenTokens(a);
	const y = mavenTokens(b);
	if (!x || !y || typeof x[0] !== "number" || typeof y[0] !== "number") return null;
	for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
		const p = x[i];
		const q = y[i];
		if (p === q) continue;
		// A missing item is 0 against a number and a release against a qualifier.
		const pp = p === undefined ? (typeof q === "number" ? 0 : "") : p;
		const qq = q === undefined ? (typeof p === "number" ? 0 : "") : q;
		if (typeof pp === "number" && typeof qq === "number") {
			const d = cmp(pp, qq);
			if (d) return d;
			continue;
		}
		if (typeof pp === "number") return 1;
		if (typeof qq === "number") return -1;
		const [pr, pn] = mavenQualifier(pp);
		const [qr, qn] = mavenQualifier(qq);
		const d = cmp(pr, qr) || (pn < qn ? -1 : pn > qn ? 1 : 0);
		if (d) return d;
	}
	return 0;
}

// ---------------------------------------------------------------- Packagist

const COMPOSER_STABILITY: Record<string, number> = { dev: 0, alpha: 1, a: 1, beta: 2, b: 2, rc: 3, "": 4, stable: 4, patch: 5, pl: 5, p: 5 };

function parseComposer(version: string): { parts: number[]; stability: number; n: number } | null {
	const m = /^v?(\d+(?:\.\d+){0,3})(?:[-._]?(dev|alpha|a|beta|b|rc|stable|patch|pl|p)[-._]?(\d+)?)?$/i.exec(version.trim());
	if (!m) return null;
	const parts = m[1].split(".").map(Number);
	while (parts.length < 4) parts.push(0);
	return { parts, stability: COMPOSER_STABILITY[(m[2] ?? "").toLowerCase()], n: m[3] ? Number(m[3]) : 0 };
}

/** Composer's order: numbers, then dev < alpha < beta < RC < stable < patch. */
export function compareComposer(a: string, b: string): number | null {
	const x = parseComposer(a);
	const y = parseComposer(b);
	if (!x || !y) return null;
	for (let i = 0; i < 4; i += 1) {
		const d = cmp(x.parts[i], y.parts[i]);
		if (d) return d;
	}
	return cmp(x.stability, y.stability) || cmp(x.n, y.n);
}

// ---------------------------------------------------------------- per ecosystem

function strictCompare(ecosystem: string, a: string, b: string): number | null {
	switch (ecosystem) {
		case "npm":
		case "cargo":
			return compareSemver(a, b);
		case "go":
			return compareSemver(a.replace(/\+incompatible$/, ""), b.replace(/\+incompatible$/, ""));
		case "pypi":
			return comparePep440(a, b);
		case "maven":
			return compareMaven(a, b);
		case "nuget":
			return compareNuget(a, b);
		case "packagist":
			return compareComposer(a, b);
		default:
			return compareOsVersions(ecosystem, a, b);
	}
}

/** Two versions in an ecosystem's order, falling back to the generic order; null when either cannot be read. */
export function compareIn(ecosystem: string, a: string, b: string): number | null {
	const strict = strictCompare(ecosystem, a, b);
	if (strict !== null || isOsEcosystem(ecosystem)) return strict;
	return compareVersions(a, b);
}

/** Whether a version is in [introduced, fixed) in its ecosystem's order. */
export function inRangeIn(ecosystem: string, version: string, [introduced, fixed]: [string, string | null]): boolean {
	const low = compareIn(ecosystem, version, introduced);
	if (low === null || low < 0) return false;
	if (fixed === null) return true;
	const high = compareIn(ecosystem, version, fixed);
	return high !== null && high < 0;
}

// ---------------------------------------------------------------- OSV ranges

export type OsvEvent = { introduced?: string; fixed?: string; last_affected?: string; limit?: string };
export type OsvRange = { type: "SEMVER" | "ECOSYSTEM"; events: OsvEvent[] };

const eventVersion = (e: OsvEvent) => e.introduced ?? e.fixed ?? e.last_affected ?? e.limit ?? "";

/** A range's events in version order ("0" first); events whose version cannot be read are dropped. */
function sortedEvents(ecosystem: string, events: OsvEvent[]): OsvEvent[] {
	const usable = events.filter((e) => e.introduced === "0" || compareIn(ecosystem, eventVersion(e), eventVersion(e)) !== null);
	return usable.slice().sort((x, y) => {
		if (x.introduced === "0") return y.introduced === "0" ? 0 : -1;
		if (y.introduced === "0") return 1;
		return compareIn(ecosystem, eventVersion(x), eventVersion(y)) ?? 0;
	});
}

/** OSV's evaluation of one range: walk the sorted events, introduced opens, fixed / last_affected / limit close. */
export function osvRangeAffects(ecosystem: string, version: string, range: OsvRange): boolean {
	if (compareIn(ecosystem, version, version) === null) return false;
	let affected = false;
	for (const e of sortedEvents(ecosystem, range.events)) {
		if (e.introduced !== undefined) {
			if (e.introduced === "0" || (compareIn(ecosystem, version, e.introduced) ?? -1) >= 0) affected = true;
		} else if (e.fixed !== undefined) {
			if ((compareIn(ecosystem, version, e.fixed) ?? -1) >= 0) affected = false;
		} else if (e.last_affected !== undefined) {
			if ((compareIn(ecosystem, version, e.last_affected) ?? -1) > 0) affected = false;
		} else if (e.limit !== undefined) {
			if ((compareIn(ecosystem, version, e.limit) ?? -1) >= 0) affected = false;
		}
	}
	return affected;
}

/** Whether a version is affected: listed one by one, or inside a range. */
export function osvAffects(ecosystem: string, version: string, ranges: OsvRange[], versions: string[] = []): boolean {
	if (versions.some((v) => v === version || compareIn(ecosystem, v, version) === 0)) return true;
	return ranges.some((r) => osvRangeAffects(ecosystem, version, r));
}

/** The lowest fixed release above a version among the ranges; null when none is named. */
export function osvFixedFor(ecosystem: string, version: string, ranges: OsvRange[]): string | null {
	let best: string | null = null;
	for (const r of ranges) {
		for (const e of r.events) {
			if (e.fixed === undefined || (compareIn(ecosystem, e.fixed, version) ?? -1) <= 0) continue;
			if (best === null || (compareIn(ecosystem, e.fixed, best) ?? 0) < 0) best = e.fixed;
		}
	}
	return best;
}

/** Ranges as [introduced, fixed) pairs for people; a range closed by last_affected or left open has no fixed release. */
export function osvDisplayRanges(ecosystem: string, ranges: OsvRange[]): [string, string | null][] {
	const out: [string, string | null][] = [];
	for (const r of ranges) {
		let open: string | null = null;
		for (const e of sortedEvents(ecosystem, r.events)) {
			if (e.introduced !== undefined) open = open ?? e.introduced;
			else if (open !== null && (e.fixed !== undefined || e.last_affected !== undefined || e.limit !== undefined)) {
				out.push([open, e.fixed ?? null]);
				open = null;
			}
		}
		if (open !== null) out.push([open, null]);
	}
	return out.slice(0, 50);
}
