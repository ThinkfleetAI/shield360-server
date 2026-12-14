// SHIELD: virtual patching — automatic protection, the plan. Pure.
//
// Every exposed CVE on an app that runs both Edge and the SDK gets the
// protection the Known CVEs screen's Protect action would give it, in
// monitor, without anyone clicking: the app's SDK virtual patches
// (layer "sdk") where a patch exists for the advisory, and the SDK's
// runtime checks for the advisory's attack classes (layer "sdk_class",
// generic.ts) where its CWE maps to one. Retire (retire.ts) takes them back
// once the app reports a fixed version, as for a protection switched on by
// hand.
//
// Each layer qualifies on its own (SHIELD: virtual patching — SDK-only apps
// get monitor protection too): the SDK layers need the app's SDK to have
// reported the vulnerable package at runtime (a code scan alone says nothing
// runs); the Edge layer needs Edge to serve the app (it has Edge routes) and
// that runtime report. A layer that cannot be switched is counted, so the
// screen can say what is missing for which layer, and left alone. Blocking
// is promote.ts's alone, and needs both.
//
// Never switches anything to block, never lowers a mode someone set, and
// touches only a layer that is off for the app: a layer already on (by hand
// or by an earlier run) is left as it is. SHIELD: virtual patching — the
// advisory's Edge rule packs too (layer "edge"), in monitor: a pack in monitor
// never blocks, whatever its routes' WAF mode (pack_modes.go), so switching it
// on changes no request. An Edge that predates pack modes is sent no monitor
// pack at all (waf-policy.ts). SHIELD: per-route request limits — and a
// denial-of-service CVE's Edge request limits on the app's routes (layer
// "edge_limits", protect-limits.ts), in monitor, only where every Edge
// instance reads limits; a limit someone set is never lowered.
//
// SHIELD: CVE function guards — and the advisory's function guards (layer
// "sdk_guard", guards.ts) where one exists for the app's package, on the same
// terms as the other SDK layers (the SDK's runtime report). Guards are
// monitor-only. A guard record in force whose guards differ from what the
// advisory gives now (the curated map or the advisory changed) is planned
// again, which rewrites its guards. CVEs whose guarded function the SDK saw
// called with request input come first (guard-reach.ts), then called ones,
// then the rest; one loaded but never called drops behind. Never marks
// anything fixed.

import type { Exposure, ExposureAsset, FlowLayer } from "./exposure";
import { GENERIC_SDK_LAYER, LIMITS_LAYER, sdkCovers, SDK_GUARD_LAYER } from "./exposure";
import { reachRank } from "./guard-reach";
import { isReadyExploit } from "./metasploit";

/** At most this many protections per environment per run; the rest follow on later runs, riskiest first. */
export const AUTO_PROTECT_MAX_PER_RUN = 50;

export type AutoProtectItem = { advisory: string; asset: string; layer: Extract<FlowLayer, "edge" | "sdk" | typeof GENERIC_SDK_LAYER | typeof LIMITS_LAYER | typeof SDK_GUARD_LAYER> };

export type AutoProtectPlan = {
	items: AutoProtectItem[];
	/** Affected apps with a layer left alone, and why: no Edge routes (the Edge layer), or the SDK did not report the package (the SDK layers, and Edge). */
	missing: { notBehindEdge: string[]; noSdk: string[] };
	/** Planned beyond the cap, for a later run. */
	deferred: number;
	/**
	 * SHIELD: virtual patching — SDK patches on an app whose virtual_patch mode is already block and with no record for
	 * the advisory: they block at once, so the run records them as block (their real state) instead of leaving them unsaid.
	 */
	sdkBlocking: { advisory: string; asset: string }[];
};

const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/** Riskiest first: known exploited, then an excellent or great Metasploit module needing no login, then EPSS, then severity, then CVSS; the advisory id breaks ties. */
export function riskOrder(a: Exposure, b: Exposure): number {
	return (
		Number(!!b.kev) - Number(!!a.kev) ||
		Number(isReadyExploit(b.metasploit)) - Number(isReadyExploit(a.metasploit)) ||
		(b.epss?.score ?? 0) - (a.epss?.score ?? 0) ||
		(SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) ||
		(b.cvss ?? 0) - (a.cvss ?? 0) ||
		a.advisory.localeCompare(b.advisory)
	);
}

/** SHIELD: CVE function guards — the order automatic protection takes CVEs in: reached first (reachability), then riskiest first. */
export function autoProtectOrder(a: Exposure, b: Exposure): number {
	return reachRank(a.reach) - reachRank(b.reach) || riskOrder(a, b);
}

// SHIELD: the app runs the SDK (a runtime report of the package, or the app's SDK reporting at all).
const reportsAtRuntime = sdkCovers;

/**
 * What to protect now. `appRoutes` is each app's Edge routes. One SDK patch
 * mode per app (virtual_patch covers every patch of the app) and one record per
 * app and set of classes are enough: a later item would find the layer on.
 */
export function planAutoProtect(exposures: Exposure[], appRoutes: Record<string, string[]>, max = AUTO_PROTECT_MAX_PER_RUN): AutoProtectPlan {
	const items: AutoProtectItem[] = [];
	const notBehindEdge = new Set<string>();
	const noSdk = new Set<string>();
	const sdkApps = new Set<string>();
	const classKeys = new Set<string>();
	const limitKeys = new Set<string>();
	const sdkBlocking: AutoProtectPlan["sdkBlocking"] = [];
	for (const e of exposures.filter((x) => !x.resolved).sort(autoProtectOrder)) {
		for (const a of e.assets) {
			if (a.status !== "affected") continue;
			// SHIELD: virtual patching, OS layer — an OS package's workload gets its Edge pack in monitor, as an app does; the
			// controller's OS inventory says it runs (no SDK runs in it), and the SDK layers never apply to it.
			if (a.kind === "workload") {
				if (a.edge.available && a.edge.mode === "off") items.push({ advisory: e.advisory, asset: a.name, layer: "edge" });
				else if (e.protections.edge.length && a.edge.reason === "not_behind_edge") notBehindEdge.add(a.name);
				continue;
			}
			if (a.kind !== "app") continue;
			const sdkLayer = a.sdk.available && a.sdk.mode === "off";
			const edgeLayer = a.edge.available && a.edge.mode === "off";
			const classLayer = !!a.generic?.sdk.available && a.generic.sdk.mode === "off";
			const wantsClass = (a.generic?.sdk.sdkClasses.length ?? 0) > 0 || (e.generic?.sdk.length ?? 0) > 0;
			// SHIELD: virtual patching — each layer on its own: Edge needs the app's Edge routes (and, as before, the SDK's
			// runtime report); the SDK layers need only the runtime report, so an app without Edge still gets them in monitor.
			const behindEdge = (appRoutes[a.name]?.length ?? 0) > 0;
			const runtime = reportsAtRuntime(a);
			const wantsEdge = edgeLayer || (e.protections.edge.length > 0 && a.edge.mode === "off" && (a.edge.reason === "not_behind_edge" || !behindEdge));
			// SHIELD: CVE function guards — off and not this screen's, or in force with other guards than the advisory gives now.
			const guardLayer = !!a.guard?.available && ((a.guard.mode === "off" && !a.guard.viaFlow) || (a.guard.viaFlow && !!a.guard.stale));
			const wantsGuard = guardLayer || (!!a.guard && !runtime);
			const wantsSdk = sdkLayer || classLayer || guardLayer || (wantsClass && !runtime) || wantsGuard;
			if (wantsEdge) {
				if (!behindEdge) notBehindEdge.add(a.name);
				else if (!runtime) noSdk.add(a.name);
				else if (edgeLayer) items.push({ advisory: e.advisory, asset: a.name, layer: "edge" });
			}
			// SHIELD: per-route request limits — a denial-of-service class: its Edge limits on the app's routes, in monitor
			// (protect-limits.ts), as the Edge layer: Edge routes and the SDK's runtime report.
			const limits = a.generic?.limits;
			if (limits && limits.reason !== "no_class") {
				if (limits.reason === "not_behind_edge" || (!limits.available && !behindEdge)) notBehindEdge.add(a.name);
				else if (limits.available && limits.mode === "off") {
					if (!runtime) noSdk.add(a.name);
					else {
						const key = JSON.stringify([a.name, [...(limits.limitKeys ?? [])].sort()]);
						if (!limitKeys.has(key)) {
							limitKeys.add(key);
							items.push({ advisory: e.advisory, asset: a.name, layer: LIMITS_LAYER });
						}
					}
				}
			}
			if (a.sdk.available && a.sdk.mode === "block" && !a.sdk.viaFlow && runtime) sdkBlocking.push({ advisory: e.advisory, asset: a.name });
			if (!wantsSdk) continue;
			if (!runtime) {
				noSdk.add(a.name);
				continue;
			}
			if (sdkLayer && !sdkApps.has(a.name)) {
				sdkApps.add(a.name);
				items.push({ advisory: e.advisory, asset: a.name, layer: "sdk" });
			}
			if (guardLayer) items.push({ advisory: e.advisory, asset: a.name, layer: SDK_GUARD_LAYER });
			if (classLayer) {
				const key = JSON.stringify([a.name, [...(a.generic?.sdk.sdkClasses ?? [])].sort()]);
				if (!classKeys.has(key)) {
					classKeys.add(key);
					items.push({ advisory: e.advisory, asset: a.name, layer: GENERIC_SDK_LAYER });
				}
			}
		}
	}
	return {
		items: items.slice(0, max),
		missing: { notBehindEdge: [...notBehindEdge].sort(), noSdk: [...noSdk].sort() },
		deferred: Math.max(0, items.length - max),
		sdkBlocking: sdkBlocking.slice(0, max),
	};
}
