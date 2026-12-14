import { normalisePackage } from "@/lib/security/rasp/advisories";
import type { Exposure, ExposureAsset, LayerMode } from "./exposure";
import { reachRank, type ReachState } from "./guard-reach";
import { compareIn, inRangeIn } from "./versions";

// SHIELD: Known CVEs by fix — the open CVEs grouped by the upgrade that clears
// them: "Upgrade lodash to 4.17.21 — clears 14 CVEs (3 KEV) on 3 apps".
// Pure and browser-safe.
//
// For each app and package (ecosystem plus the ecosystem's normalized name),
// the candidate targets are the fixed releases of the app's affected CVEs in
// that package. A target clears a CVE for the app when it is at or above the
// CVE's fixed release for the app's version and in none of the advisory's
// affected ranges (a later branch can bring the bug back), compared in the
// ecosystem's order (versions.ts). The app's target is the one that clears the
// most; on a tie, the lowest (the smallest upgrade). Apps that land on the
// same package and target share a group. What the target leaves (a CVE fixed
// only on another release branch) gets the next best target; a CVE with no
// fixed release for an app goes into the package's "no fix" group, where only
// protection helps.
//
// Groups sort by the risk they clear: known exploited (KEV) first, then CVEs
// whose vulnerable function the app called (function guard reachability),
// then the summed EPSS, the number of CVEs, the worst severity; "no fix"
// groups last.

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info", "unknown"];
const severityRank = (s: string) => {
	const i = SEVERITY_ORDER.indexOf((s || "unknown").toLowerCase());
	return i < 0 ? SEVERITY_ORDER.length : i;
};

/** A protection on one app for one CVE, and what it does now. Verification is per patch layer. */
export type FixProtectionKind = "edge_patch" | "sdk_patch" | "guard" | "edge_limits" | "generic_sdk" | "generic_edge" | "os_containment";
export type FixProtection = { kind: FixProtectionKind; mode: LayerMode };
export type FixVerification = "verified" | "failed" | "unverified";

/** One app's state for one CVE in a group. */
export type FixCveApp = {
	app: string;
	version: string;
	fixed: string | null;
	reach: ReachState | null;
	/** The protections that are on now (mode other than off). */
	protections: FixProtection[];
	/** The verdict of the patches that are on: failed beats verified; null when no patch layer is on. */
	verification: FixVerification | null;
};

export type FixCve = {
	advisory: string;
	title: string;
	severity: string;
	kev: boolean;
	epss: number | null;
	coverage: Exposure["coverage"];
	apps: FixCveApp[];
};

export type FixGroupApp = { app: string; versions: string[]; cves: number };

export type FixGroup = {
	/** Stable: ecosystem, normalized package and target. */
	id: string;
	ecosystem: string;
	/** The package name as the first app reported it. */
	package: string;
	/** The release to upgrade to; null: no fixed release for these CVEs. */
	target: string | null;
	apps: FixGroupApp[];
	cves: FixCve[];
	/** Distinct CVEs, KEV among them, reachable (reached or called by some app). */
	cveCount: number;
	kevCount: number;
	reachableCount: number;
	epssSum: number;
	worstSeverity: string;
};

/** The verdict of one app's patches for one advisory, from the verification views. */
export type VerificationLookup = (advisory: string, app: string) => FixVerification | null;

/** A lookup over verification rows (lib/red-team/cve/store.ts VerificationView), failed first. */
export function verificationLookup(rows: { advisory: string; asset: string; state: string }[] | null | undefined): VerificationLookup {
	const map = new Map<string, FixVerification>();
	for (const r of rows ?? []) {
		const key = `${r.advisory}\u0000${r.asset}`;
		const state: FixVerification = r.state === "failed" ? "failed" : r.state === "verified" ? "verified" : "unverified";
		const prev = map.get(key);
		if (!prev || state === "failed" || (state === "verified" && prev === "unverified")) map.set(key, state);
	}
	return (advisory, app) => map.get(`${advisory}\u0000${app}`) ?? null;
}

const on = (s: { available?: boolean; mode: LayerMode } | undefined): s is { available?: boolean; mode: LayerMode } => !!s && s.available !== false && s.mode !== "off";

/** What protects one app for one CVE now: each layer that is on. */
export function protectionsOf(asset: ExposureAsset): FixProtection[] {
	const out: FixProtection[] = [];
	if (on(asset.edge)) out.push({ kind: "edge_patch", mode: asset.edge.mode });
	if (on(asset.sdk)) out.push({ kind: "sdk_patch", mode: asset.sdk.mode });
	if (on(asset.guard)) out.push({ kind: "guard", mode: asset.guard.mode });
	if (on(asset.generic?.limits)) out.push({ kind: "edge_limits", mode: asset.generic!.limits!.mode });
	if (on(asset.generic?.sdk)) out.push({ kind: "generic_sdk", mode: asset.generic!.sdk.mode });
	if (on(asset.generic?.edge)) out.push({ kind: "generic_edge", mode: asset.generic!.edge.mode });
	const containment = asset.os?.containment.mode;
	if (containment && containment !== "off") out.push({ kind: "os_containment", mode: containment as LayerMode });
	return out;
}

/** Whether upgrading to `target` clears this CVE for an app: at or above its fixed release, and in none of the affected ranges. */
export function clears(ecosystem: string, target: string, fixed: string | null, ranges: [string, string | null][]): boolean {
	if (fixed === null) return false;
	const vs = compareIn(ecosystem, target, fixed);
	if (vs === null || vs < 0) return false;
	return !ranges.some((r) => inRangeIn(ecosystem, target, r));
}

/** Of the candidates, the one that clears the most; on a tie the lowest version. null when none clears anything. */
export function bestTarget(ecosystem: string, candidates: string[], cleared: (target: string) => number): string | null {
	let best: string | null = null;
	let bestCount = 0;
	for (const t of Array.from(new Set(candidates))) {
		const n = cleared(t);
		if (n === 0) continue;
		if (best === null || n > bestCount || (n === bestCount && (compareIn(ecosystem, t, best) ?? 0) < 0)) {
			best = t;
			bestCount = n;
		}
	}
	return best;
}

type Hit = { exposure: Exposure; asset: ExposureAsset };

/** Higher risk cleared first; "no fix" groups last. */
export function compareFixGroups(a: FixGroup, b: FixGroup): number {
	return (
		Number(a.target === null) - Number(b.target === null) ||
		b.kevCount - a.kevCount ||
		b.reachableCount - a.reachableCount ||
		b.epssSum - a.epssSum ||
		b.cveCount - a.cveCount ||
		severityRank(a.worstSeverity) - severityRank(b.worstSeverity) ||
		b.apps.length - a.apps.length ||
		a.package.localeCompare(b.package) ||
		String(a.target).localeCompare(String(b.target))
	);
}

const isReachable = (r: ReachState | null) => r === "reached" || r === "called";

/**
 * The open CVEs of these exposures grouped by the upgrade that clears them.
 * Only affected assets count; resolved exposures are left out.
 */
export function groupByFix(exposures: Exposure[], verification: VerificationLookup = () => null): FixGroup[] {
	// app + ecosystem + package → the CVEs affecting it
	const perApp = new Map<string, Hit[]>();
	for (const exposure of exposures) {
		if (exposure.resolved) continue;
		for (const asset of exposure.assets) {
			if (asset.status !== "affected") continue;
			const key = JSON.stringify([asset.ecosystem, normalisePackage(asset.ecosystem, asset.package), asset.name]);
			const list = perApp.get(key);
			if (list) list.push({ exposure, asset });
			else perApp.set(key, [{ exposure, asset }]);
		}
	}

	type Draft = { ecosystem: string; package: string; target: string | null; apps: Map<string, { versions: Set<string>; advisories: Set<string> }>; cves: Map<string, { exposure: Exposure; apps: FixCveApp[] }> };
	const groups = new Map<string, Draft>();
	const add = (ecosystem: string, pkg: string, display: string, target: string | null, hit: Hit) => {
		const id = JSON.stringify([ecosystem, pkg, target]);
		let g = groups.get(id);
		if (!g) {
			g = { ecosystem, package: display, target, apps: new Map(), cves: new Map() };
			groups.set(id, g);
		}
		const app = g.apps.get(hit.asset.name) ?? { versions: new Set<string>(), advisories: new Set<string>() };
		app.versions.add(hit.asset.version);
		app.advisories.add(hit.exposure.advisory);
		g.apps.set(hit.asset.name, app);
		const cve = g.cves.get(hit.exposure.advisory) ?? { exposure: hit.exposure, apps: [] };
		if (!cve.apps.some((a) => a.app === hit.asset.name)) {
			const protections = protectionsOf(hit.asset);
			const patched = protections.some((p) => p.kind === "edge_patch" || p.kind === "sdk_patch");
			cve.apps.push({
				app: hit.asset.name,
				version: hit.asset.version,
				fixed: hit.asset.fixed,
				reach: hit.asset.reach?.state ?? null,
				protections,
				verification: patched ? (verification(hit.exposure.advisory, hit.asset.name) ?? "unverified") : null,
			});
		}
		g.cves.set(hit.exposure.advisory, cve);
	};

	for (const [key, hits] of Array.from(perApp.entries())) {
		const [ecosystem, pkg] = JSON.parse(key) as [string, string, string];
		const display = hits[0].asset.package;
		// The best target first; what it leaves (another release branch) gets the next best, until none clears anything.
		let left = hits;
		while (left.length) {
			const pool = left;
			const clearedBy = (t: string) => pool.filter((h) => clears(ecosystem, t, h.asset.fixed, h.exposure.ranges));
			const target = bestTarget(
				ecosystem,
				pool.map((h) => h.asset.fixed).filter((f): f is string => !!f),
				(t) => new Set(clearedBy(t).map((h) => h.exposure.advisory)).size
			);
			if (target === null) {
				for (const h of pool) add(ecosystem, pkg, display, null, h);
				break;
			}
			const cleared = new Set(clearedBy(target));
			for (const h of cleared) add(ecosystem, pkg, display, target, h);
			left = pool.filter((h) => !cleared.has(h));
		}
	}

	const out: FixGroup[] = [];
	for (const [id, g] of Array.from(groups.entries())) {
		const cves: FixCve[] = Array.from(g.cves.values())
			.map(({ exposure: e, apps }) => ({
				advisory: e.advisory,
				title: e.title,
				severity: e.severity,
				kev: !!e.kev,
				epss: e.epss?.score ?? null,
				coverage: e.coverage,
				apps: apps.sort((a, b) => a.app.localeCompare(b.app)),
			}))
			.sort(
				(a, b) =>
					Number(b.kev) - Number(a.kev) ||
					Number(b.apps.some((x) => isReachable(x.reach))) - Number(a.apps.some((x) => isReachable(x.reach))) ||
					(b.epss ?? -1) - (a.epss ?? -1) ||
					severityRank(a.severity) - severityRank(b.severity) ||
					a.advisory.localeCompare(b.advisory)
			);
		const reachRanked = (c: FixCve) => c.apps.map((a) => a.reach).filter((r): r is ReachState => r !== null).sort((x, y) => reachRank(x) - reachRank(y))[0] ?? null;
		out.push({
			id,
			ecosystem: g.ecosystem,
			package: g.package,
			target: g.target,
			apps: Array.from(g.apps.entries())
				.map(([app, v]) => ({ app, versions: Array.from(v.versions).sort((x, y) => compareIn(g.ecosystem, x, y) ?? x.localeCompare(y)), cves: v.advisories.size }))
				.sort((a, b) => b.cves - a.cves || a.app.localeCompare(b.app)),
			cves,
			cveCount: cves.length,
			kevCount: cves.filter((c) => c.kev).length,
			reachableCount: cves.filter((c) => isReachable(reachRanked(c))).length,
			epssSum: Math.round(cves.reduce((n, c) => n + (c.epss ?? 0), 0) * 1e6) / 1e6,
			worstSeverity: cves.map((c) => c.severity).sort((a, b) => severityRank(a) - severityRank(b))[0] ?? "unknown",
		});
	}
	return out.sort(compareFixGroups);
}
