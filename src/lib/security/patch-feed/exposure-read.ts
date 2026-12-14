import prisma from "@/lib/prisma";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { ch, num } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getEdgeSettings } from "@/lib/platform/edge/store";
import type { EdgeWafExclusion, EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { normalisePackage } from "@/lib/security/rasp/advisories";
import { effectiveRaspSettings, getRaspDefaults } from "@/lib/security/rasp/defaults";
import { settingsOfRow } from "@/lib/security/rasp/settings";
import { defaultRaspSettings, NEVER_BLOCKS, type RaspAttackType, type RaspSettings } from "@/lib/security/rasp/types";
import { applyEdge, compileEdge, wafModeOn } from "@/lib/security/rules/compile";
import type { SecurityRule } from "@/lib/security/rules/model";
import { appRoutesOf, readHits, readInventory } from "@/lib/security/rules/read";
import { getRuleSet, type StoredRuleSet } from "@/lib/security/rules/store";
import { TRAFFIC_WINDOW_MS } from "@/lib/security/rules/traffic";
import { consoleLog } from "@/utils/log";
import { ensurePatchFeed } from "./catalog";
import { readCodeSightings } from "./code-components";
import { activePatchFeed, BUNDLED_CATALOG, getAdvisories, getEdgeRulePacks, getSdkPatchRules } from "./effective";
import {
	compareExposures,
	coverageSummary,
	EXPOSURE_LOOKBACK_DAYS,
	flowKey,
	matchExposures,
	signalsFor,
	STALE_AFTER_MS,
	withLayerState,
	type Catalog,
	type ComponentSighting,
	type CoverageSummary,
	type Exposure,
	GENERIC_SDK_LAYER,
	LIMITS_LAYER,
	SDK_GUARD_LAYER,
	withReach,
	type FlowLayer,
	type FlowRecord,
	type LayerContext,
	type LayerMode,
	type ProtectLayer,
} from "./exposure";
import { classExclusionCheck } from "./generic-edge";
// SHIELD: per-route request limits.
import { effectiveRouteLimits } from "@/lib/platform/edge/request-limits";
import { edgeLimitsSupported } from "./edge-limits";
import { knownCveImportEnabled } from "./import-run";
import { latestImportRun, readImportedFor, readImportedPackages, readSignals, type ImportStatus } from "./import-store";
import type { EnvironmentPatch } from "./org-draft";
import { environmentPatches } from "./org-patches";
// SHIELD: virtual patching, OS layer — Edge shielding and runtime containment of OS package assets.
import { readOsLayer } from "@/lib/security/os-layer/os-layer-read";
// SHIELD: CVE function guards — what the SDKs reported of their guards.
import { readGuardReach } from "./guard-reach-store";
// SHIELD: Edge route → service links from traces, and the apps that run the SDK.
import { readEdgeServiceLinks, withSameNameRoutes, withServiceRoutes } from "./edge-links";
import { edgeRoutedApps } from "@/lib/security/code/exposure";
import { patchFeedPublicKeys } from "./signature";
import { patchFeedUrl } from "./pull";

// SHIELD: virtual patching — the reads behind the Known CVEs screen, for one
// environment (the caller's current project's; never named by a request).
// One bounded ClickHouse read of what the apps reported (the components
// table is shared by tenants: the tenant's predicate is on every query, and
// the read is refused without it), Postgres for the settings. A part that
// cannot be read is named as unavailable, never shown as off or empty.
//
// Imported advisories (public OSV.dev data, import-run.ts) are global: the
// components read asks for the bundled catalog's packages and the packages
// the import holds advisories for, then only the imported advisories of
// packages this environment reported are read from Postgres, and KEV/EPSS
// only for the CVE ids that matched.
//
// The packages each target's latest code scan found (code-components.ts,
// Postgres, bounded) are sightings too, beside the runtime ones; when they
// cannot be read, "code_components" is named unavailable.

export const MAX_SIGHTINGS = 50_000;
/** Above this many package names the read is not narrowed by name (the names travel as a query parameter); the LIMIT still bounds it. */
export const MAX_NAME_FILTER = 2000;
export const HITS_WINDOW_DAYS = 7;
const MAX_RECENT_HITS = 50;

/** "components": what the apps' SDKs reported at runtime; "code_components": what code scans found (the SBOM). SHIELD: "guard_reach": what the SDKs reported of their CVE function guards. */
export type ExposurePart = "components" | "code_components" | "edge" | "rasp" | "imported" | "guard_reach" | /** SHIELD: which services each Edge route serves (traces). */ "edge_links" | /** SHIELD: which apps run the SDK. */ "sdk_apps";

/**
 * SHIELD: the CVE protection feed's setup, for the page's notice: "on" (a
 * verified feed is in force), "waiting" (the public key is set, no verified
 * feed yet), "invalid_key" (the key is set but unreadable) or "off" (no key:
 * only the built-in catalog and this environment's own approved patches).
 * `pull`: SHIELD360_PATCH_FEED_URL is set and usable. `builtIn`: what the
 * built-in catalog holds.
 */
export type FeedSetup = { state: "on" | "waiting" | "invalid_key" | "off"; pull: boolean; builtIn: { edgePacks: number; sdkRules: number } };

export function feedSetupOf(feed: { version: string; publishedAt: string } | null, env: Record<string, string | undefined> = process.env): FeedSetup {
	const keys = patchFeedPublicKeys(env);
	const url = patchFeedUrl(env);
	const state = feed ? "on" : keys === "invalid" ? "invalid_key" : Array.isArray(keys) ? "waiting" : "off";
	return { state, pull: !!url && url !== "invalid", builtIn: { edgePacks: BUNDLED_CATALOG.edgePacks.length, sdkRules: BUNDLED_CATALOG.sdkRules.filter((r) => !r.example).length } };
}

/** Whether either package source could not be read (the exposures may then be missing some). */
export const componentsUnavailable = (unavailable: ExposurePart[]) => unavailable.includes("components") || unavailable.includes("code_components");

export type ExposureList = {
	exposures: Exposure[];
	unavailable: ExposurePart[];
	feed: { version: string; publishedAt: string } | null;
	window: { days: number };
	/** Open exposures of this environment by coverage state. */
	coverage: CoverageSummary;
	/** The public advisory import: whether it is switched on, and its latest run (null: never ran). */
	import: { enabled: boolean; last: ImportStatus };
	/** SHIELD: the CVE protection feed's setup (absent: a response from before it existed). */
	feedSetup?: FeedSetup;
};

/** The ecosystem-agnostic name form both sides are compared in: lower case, runs of `-_.` as `-` (narrower checks follow in JS). */
export const looseName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

/** The components read: every version of a catalog package each app reported in the window, with first and last report (every package when `byName` is false). */
export function sightingsQuery(tenantId: string, now: Date, byName = true): string {
	const since = new Date(now.getTime() - EXPOSURE_LOOKBACK_DAYS * 86_400_000);
	return `SELECT app, ecosystem, name, version, toString(min(seen_at)) AS first_seen, toString(max(seen_at)) AS last_seen
		FROM ${COLLECTOR_TABLES.raspComponents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(since)} AND seen_at <= ${ch(now)} AND ecosystem != 'runtime'
			${byName ? "AND replaceRegexpAll(lower(name), '[-_.]+', '-') IN {names:Array(String)}" : ""}
		GROUP BY app, ecosystem, name, version ORDER BY app, ecosystem, name, version LIMIT ${MAX_SIGHTINGS}`;
}

export const MAX_SDK_APPS = 1000;

/** SHIELD: the apps whose SDK reported anything at runtime lately (the SDKs report their packages at start and daily). */
export function sdkAppsQuery(tenantId: string, now: Date): string {
	const since = new Date(now.getTime() - STALE_AFTER_MS);
	return `SELECT app FROM ${COLLECTOR_TABLES.raspComponents}
		WHERE ${tenantPredicate(tenantId)} AND seen_at >= ${ch(since)} AND seen_at <= ${ch(now)} AND app != ''
		GROUP BY app ORDER BY app LIMIT ${MAX_SDK_APPS}`;
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

async function collectorRead(tenantId: string, query: string, params: Record<string, unknown>): Promise<Record<string, unknown>[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) throw Object.assign(new Error(typeof err === "string" ? err.slice(0, 200) : "ClickHouse query failed"), { cause: err });
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/** What the apps reported of the catalog's packages (and `extraNames`, the imported ones); null when it could not be read. An absent table is no reports yet. */
export async function readSightings(tenantId: string, catalog: Catalog, now: Date, extraNames: string[] = []): Promise<ComponentSighting[] | null> {
	const names = Array.from(new Set([...catalog.advisories.flatMap((a) => a.packages), ...extraNames].map(looseName)));
	if (!names.length) return [];
	try {
		const byName = names.length <= MAX_NAME_FILTER;
		const rows = await collectorRead(tenantId, sightingsQuery(tenantId, now, byName), byName ? { names } : {});
		return rows
			.map((r) => ({ app: str(r.app), ecosystem: str(r.ecosystem), name: str(r.name), version: str(r.version), firstSeen: str(r.first_seen), lastSeen: str(r.last_seen) }))
			.filter((s) => s.app && s.ecosystem && s.name && s.version && s.lastSeen);
	} catch (err) {
		if (isMissingTable(err) || isMissingTable((err as { cause?: unknown }).cause)) return [];
		consoleLog(`Known CVEs: components unavailable (${err instanceof Error ? err.name : "error"})`);
		return null;
	}
}

/** SHIELD: the apps whose SDK reported at runtime lately; an absent table is none yet. Throws when it cannot be read. */
export async function readSdkApps(tenantId: string, now: Date): Promise<string[]> {
	try {
		return (await collectorRead(tenantId, sdkAppsQuery(tenantId, now), {})).map((r) => str(r.app)).filter(Boolean);
	} catch (err) {
		if (isMissingTable(err) || isMissingTable((err as { cause?: unknown }).cause)) return [];
		throw err;
	}
}

export type FlowRow = { advisory: string; asset: string; layer: string; mode: string; previous: unknown };

export function flowMap(rows: FlowRow[]): Map<string, FlowRecord> {
	const out = new Map<string, FlowRecord>();
	for (const r of rows) {
		if ((r.layer !== "edge" && r.layer !== "sdk" && r.layer !== GENERIC_SDK_LAYER && r.layer !== LIMITS_LAYER && r.layer !== SDK_GUARD_LAYER) || (r.mode !== "monitor" && r.mode !== "block")) continue;
		out.set(flowKey(r.advisory, r.asset, r.layer), { advisory: r.advisory, asset: r.asset, layer: r.layer as FlowLayer, mode: r.mode, previous: r.previous });
	}
	return out;
}

/** The records of protections this screen switched on that are in force. */
export async function activeFlows(databaseConfigId: string): Promise<FlowRow[]> {
	return prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, retiredAt: null },
		select: { advisory: true, asset: true, layer: true, mode: true, previous: true },
		take: 2000,
	});
}

/** An app's virtual_patch mode as its SDK gets it. */
export function sdkModeOf(settings: RaspSettings): LayerMode {
	if (!settings.enabled || settings.killSwitch) return "off";
	return settings.attacks.virtual_patch ?? settings.mode;
}

/** SHIELD: generic protection — an app's mode for one RASP attack type as its SDK gets it (XSS never blocks). */
export function attackModeOf(settings: RaspSettings, type: RaspAttackType): LayerMode {
	if (!settings.enabled || settings.killSwitch) return "off";
	const mode = settings.attacks[type] ?? settings.mode;
	return mode === "block" && NEVER_BLOCKS.has(type) ? "monitor" : mode;
}

/** The WAF exclusions Edge is sent: the settings' and those the rules engine's allow rules compile to. */
export function effectiveExclusions(stored: StoredRuleSet, waf: EdgeWafSettings, appRoutes: Record<string, string[]>): EdgeWafExclusion[] {
	try {
		return applyEdge(waf, compileEdge(stored.set, { settings: waf, appRoutes, ourPeople: [] }).edge).exclusions;
	} catch {
		return waf.exclusions;
	}
}

export type Layers = {
	stored: StoredRuleSet | null;
	waf: EdgeWafSettings | null;
	appRoutes: Record<string, string[]>;
	/** Each app's own settings and what it gets; null when RASP settings could not be read. */
	rasp: { own: (app: string) => RaspSettings; effective: (app: string) => RaspSettings; apply: (own: RaspSettings) => RaspSettings } | null;
	/** SHIELD: per-route request limits — every recent Edge instance reads them (edge-limits.ts limitsSupported). Absent: false. */
	limitsSupported?: boolean;
	/** SHIELD: the apps whose SDK reports at runtime (components lately, or RASP activity); null: unknown. */
	sdkApps?: Set<string> | null;
	/** SHIELD: every app seen running (sdkApps, Edge's apps and the services behind its routes); null: unknown. */
	runningApps?: Set<string> | null;
};

/** Every setting the layer state is read from; a part that fails is null and named. */
export async function readLayers(databaseConfigId: string, apps: string[], unavailable: ExposurePart[], now: Date): Promise<Layers> {
	const part = async <T>(name: ExposurePart, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`Known CVEs: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
			if (!unavailable.includes(name)) unavailable.push(name);
			return null;
		}
	};
	const [stored, edge, rows, defaults, limitsSupported] = await Promise.all([
		part("edge", () => getRuleSet(databaseConfigId)),
		part("edge", () => getEdgeSettings(databaseConfigId)),
		part("rasp", () => (apps.length ? prisma.raspSetting.findMany({ where: { databaseConfigId, app: { in: apps.slice(0, 500) } } }) : Promise.resolve([]))),
		part("rasp", () => getRaspDefaults(databaseConfigId)),
		// SHIELD: per-route request limits — whether Edge here enforces them (false when unreadable: never claimed then).
		edgeLimitsSupported(databaseConfigId, now).catch(() => false),
	]);
	let appRoutes: Record<string, string[]> = stored?.appRoutes ?? {};
	// SHIELD: the services behind each Edge route (traces) and the apps that run the SDK, read beside the inventory.
	const [inv, links, sdkReporting, edgeRoutes] = await Promise.all([
		stored ? part("edge", () => readInventory(databaseConfigId, stored, [], now)) : Promise.resolve(null),
		part("edge_links", () => readEdgeServiceLinks(databaseConfigId, now)),
		part("sdk_apps", () => readSdkApps(databaseConfigId, now)),
		// Only adds links, so a failed read here leaves the trace links as they are.
		edgeRoutedApps(databaseConfigId, now).catch(() => null),
	]);
	if (inv) appRoutes = appRoutesOf(inv);
	if (links) appRoutes = withServiceRoutes(appRoutes, links);
	// SHIELD: a route named like a workload serves it, for apps whose SDK does not continue Edge's trace.
	if (edgeRoutes) appRoutes = withSameNameRoutes(appRoutes, edgeRoutes);
	let sdkApps: Set<string> | null = null;
	if (sdkReporting) {
		sdkApps = new Set(sdkReporting);
		if (inv) for (const [app, v] of Array.from(inv.apps.entries())) if (v.raspActive) sdkApps.add(app);
	}
	const runningApps = sdkApps && inv ? new Set([...Array.from(sdkApps), ...Array.from(inv.apps.keys()), ...Object.keys(appRoutes)]) : null;
	let rasp: Layers["rasp"] = null;
	if (rows && defaults) {
		const byApp = new Map(rows.map((r) => [r.app, settingsOfRow(r as Parameters<typeof settingsOfRow>[0])]));
		const own = (app: string) => byApp.get(app) ?? defaultRaspSettings(app);
		const apply = (settings: RaspSettings) => effectiveRaspSettings(settings, defaults.defaults);
		rasp = { own, effective: (app: string) => apply(own(app)), apply };
	}
	return { stored, waf: edge?.waf ?? null, appRoutes, rasp, limitsSupported, sdkApps, runningApps };
}

export function layerContext(layers: Layers, flows: Map<string, FlowRecord>): LayerContext {
	const { stored, waf, rasp } = layers;
	return {
		edge:
			stored && waf
				? {
						rulePacks: waf.rulePacks,
						overrides: stored.set.groups.packs,
						// SHIELD: virtual patching — pack modes.
						packModes: stored.set.groups.packModes,
						appRoutes: layers.appRoutes,
						routeMode: (route) => wafModeOn(waf, route),
						classExcluded: classExclusionCheck(effectiveExclusions(stored, waf, layers.appRoutes)),
						// SHIELD: per-route request limits.
						routeLimits: (route) => effectiveRouteLimits(waf.limits, route),
						limitsSupported: layers.limitsSupported === true,
					}
				: null,
		sdkMode: rasp ? (app) => sdkModeOf(rasp.effective(app)) : null,
		sdkAttackMode: rasp ? (app, type) => attackModeOf(rasp.effective(app), type) : null,
		flows,
		// SHIELD: which apps run the SDK, and which run at all.
		sdkApps: layers.sdkApps ?? null,
		runningApps: layers.runningApps ?? null,
	};
}

export function currentCatalog(): Catalog {
	return { advisories: getAdvisories(), packs: getEdgeRulePacks(), sdkRules: getSdkPatchRules() };
}

/** The Known CVEs list for one environment. */
export async function readExposures(databaseConfigId: string, now = new Date()): Promise<ExposureList> {
	return (await readExposuresWithLayers(databaseConfigId, now)).list;
}

/** The list and the settings it was read from (the protect action plans against the same reads). */
export async function readExposuresWithLayers(databaseConfigId: string, now = new Date()): Promise<{ list: ExposureList; layers: Layers }> {
	await ensurePatchFeed();
	// SHIELD: virtual patching — this environment's approved drafts are patches here (org-patches.ts).
	const catalog: Catalog = withEnvironmentPatches(currentCatalog(), await readEnvironmentPatches(databaseConfigId));
	const unavailable: ExposurePart[] = [];
	const imported = await readImportedPart(unavailable);
	const [runtime, code] = await Promise.all([readSightings(databaseConfigId, catalog, now, imported.packages.map((p) => p.package)), readCodePart(databaseConfigId)]);
	if (runtime === null) unavailable.push("components");
	if (code === null) unavailable.push("code_components");
	const sightings = runtime === null && code === null ? null : [...(runtime ?? []), ...(code ?? [])];
	if (sightings?.length && imported.packages.length) {
		const reported = new Set(sightings.map((s) => `${s.ecosystem}\u0000${normalisePackage(s.ecosystem, s.name)}`));
		const mine = imported.packages.filter((p) => reported.has(`${p.ecosystem}\u0000${p.package}`));
		catalog.imported = await importedPart(unavailable, () => readImportedFor(mine), []);
	}
	let matched = matchExposures(sightings ?? [], catalog, now);
	if (matched.length) {
		const signals = await importedPart(unavailable, () => readSignals(matched.flatMap((e) => [e.advisory, ...e.aliases])), {});
		matched = matched.map((e) => ({ ...e, ...signalsFor([e.advisory, ...e.aliases], signals) })).sort(compareExposures);
	}
	const apps = Array.from(new Set(matched.flatMap((e) => e.assets.map((a) => a.name))));
	const [layers, flows] = await Promise.all([readLayers(databaseConfigId, apps, unavailable, now), activeFlows(databaseConfigId)]);
	const layered = withLayerState(matched, layerContext(layers, flowMap(flows)));
	// SHIELD: CVE function guards — reachability, only for apps that have a guard; unreadable is named, never "not reached".
	const guardApps = Array.from(new Set(layered.flatMap((e) => e.assets.filter((a) => a.guard).map((a) => a.name))));
	let reached = layered;
	if (guardApps.length) {
		try {
			reached = withReach(layered, await readGuardReach(databaseConfigId, guardApps, now), now);
		} catch (err) {
			consoleLog(`Known CVEs: guard reachability unavailable (${err instanceof Error ? err.name : "error"})`);
			unavailable.push("guard_reach");
		}
	}
	const exposures = await readOsLayer(databaseConfigId, reached, layers.stored && layers.waf ? layers.appRoutes : null, flows, now);
	return {
		list: {
			exposures,
			unavailable,
			feed: activePatchFeed(),
			window: { days: EXPOSURE_LOOKBACK_DAYS },
			coverage: coverageSummary(exposures),
			import: { enabled: knownCveImportEnabled(), last: imported.last },
				// SHIELD: the CVE protection feed's setup, for the page's notice.
				feedSetup: feedSetupOf(activePatchFeed()),
		},
		layers,
	};
}

/** SHIELD: virtual patching — the catalog with the environment's own approved patches added. */
export function withEnvironmentPatches(catalog: Catalog, patches: EnvironmentPatch[]): Catalog {
	if (!patches.length) return catalog;
	return { ...catalog, packs: [...catalog.packs, ...patches.flatMap((p) => (p.pack ? [p.pack] : []))], sdkRules: [...catalog.sdkRules, ...patches.flatMap((p) => (p.rule ? [p.rule] : []))] };
}

/** The environment's approved patches; none (logged) when they cannot be read, so the list still shows. */
async function readEnvironmentPatches(databaseConfigId: string): Promise<EnvironmentPatch[]> {
	try {
		return await environmentPatches(databaseConfigId);
	} catch (err) {
		consoleLog(`Known CVEs: environment patches unavailable (${err instanceof Error ? err.name : "error"})`);
		return [];
	}
}

/** The code scans' packages as sightings; null when they could not be read. */
async function readCodePart(databaseConfigId: string): Promise<ComponentSighting[] | null> {
	try {
		return await readCodeSightings(databaseConfigId);
	} catch (err) {
		consoleLog(`Known CVEs: code-scan components unavailable (${err instanceof Error ? err.name : "error"})`);
		return null;
	}
}

/** One read of public advisory data; a failure names "imported" as unavailable and answers the fallback. */
async function importedPart<T>(unavailable: ExposurePart[], read: () => Promise<T>, fallback: T): Promise<T> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`Known CVEs: imported advisories unavailable (${err instanceof Error ? err.name : "error"})`);
		if (!unavailable.includes("imported")) unavailable.push("imported");
		return fallback;
	}
}

/** The packages the import holds advisories for, and its latest run. */
async function readImportedPart(unavailable: ExposurePart[]): Promise<{ packages: { ecosystem: string; package: string }[]; last: ImportStatus }> {
	const last = await importedPart(unavailable, latestImportRun, null);
	if (!last) return { packages: [], last };
	return { packages: await importedPart(unavailable, readImportedPackages, []), last };
}

// ------------------------------------------------------------------ detail

export type PatchHit = { layer: ProtectLayer; rule: string; app: string; decision: string; events: number; lastSeen: string };

export type ExposureDetail = {
	exposure: Exposure;
	/** Edge matches per pack rule id over the rules engine's traffic window; RASP events per rule, app and decision over HITS_WINDOW_DAYS. null: none to read, or unavailable. */
	hits: { edge: Record<string, number> | null; edgeHours: number; rasp: PatchHit[] | null; raspDays: number };
	unavailable: ExposurePart[];
};

/** SHIELD: CVE impact reports ask for up to this many days of RASP matches. */
export const MAX_HITS_WINDOW_DAYS = 30;

/** RASP events of these virtual-patch rules over the hits window, per rule, app and decision. */
export function raspHitsQuery(tenantId: string, now: Date, days: number = HITS_WINDOW_DAYS): string {
	const window = Math.min(Math.max(1, Math.floor(days) || HITS_WINDOW_DAYS), MAX_HITS_WINDOW_DAYS);
	const since = new Date(now.getTime() - window * 86_400_000);
	return `SELECT rule, app, decision, sum(count) AS events, toString(max(occurred_at)) AS last_seen
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(since)} AND occurred_at <= ${ch(now)} AND rule IN {rules:Array(String)}
		GROUP BY rule, app, decision ORDER BY events DESC, rule, app LIMIT ${MAX_RECENT_HITS}`;
}

/** A stand-in rule per Edge pack rule id, so the rules engine's hit reader counts its matches. */
export function packHitRules(ruleIds: number[]): SecurityRule[] {
	return ruleIds.slice(0, 40).map((ruleId) => ({
		id: `pack-${ruleId}`,
		name: String(ruleId),
		enabled: true,
		threat: { kind: "managed_rule", ruleId },
		source: { kind: "any" },
		target: { apps: [], paths: [], methods: [] },
		action: { type: "block" },
		enforcedAt: "edge",
		note: "",
		changedAt: null,
		changedByUserId: null,
	})) as SecurityRule[];
}

/** One advisory's exposure with the matches its rules had lately; null when it affects nothing here. */
export async function readExposureDetail(databaseConfigId: string, advisory: string, now = new Date()): Promise<ExposureDetail | null> {
	const list = await readExposures(databaseConfigId, now);
	const exposure = list.exposures.find((e) => e.advisory === advisory);
	if (!exposure) return null;
	const unavailable = [...list.unavailable];
	return { exposure, hits: await readPatchHits(databaseConfigId, exposure, unavailable, now), unavailable };
}

/**
 * SHIELD: the matches one exposure's virtual-patch rules had lately: Edge
 * matches per pack rule id over the rules engine's traffic window, RASP
 * events over `raspDays` (at most MAX_HITS_WINDOW_DAYS). Two bounded reads,
 * none when the exposure has no patch; a part that fails is named in
 * `unavailable`. The CVE impact report calls it for exposures it already read.
 */
export async function readPatchHits(databaseConfigId: string, exposure: Exposure, unavailable: ExposurePart[], now = new Date(), raspDays: number = HITS_WINDOW_DAYS): Promise<ExposureDetail["hits"]> {
	const days = Math.min(Math.max(1, Math.floor(raspDays) || HITS_WINDOW_DAYS), MAX_HITS_WINDOW_DAYS);
	const ruleIds = exposure.protections.edge.flatMap((p) => p.ruleIds);
	let edge: Record<string, number> | null = null;
	if (ruleIds.length) {
		const hits = await readHits(databaseConfigId, packHitRules(ruleIds), [], now).catch(() => null);
		if (hits && !hits.unavailable.includes("edge")) {
			edge = {};
			for (const id of ruleIds) edge[String(id)] = hits.rules[`pack-${id}`]?.edge ?? 0;
		} else if (!unavailable.includes("edge")) unavailable.push("edge");
	}
	// SHIELD: CVE function guards — a guard's events carry the rule `vp.<id>`.
	const rules = [...exposure.protections.sdk.map((r) => r.id), ...(exposure.guards ?? []).map((g) => `vp.${g.rule.id}`)];
	let rasp: PatchHit[] | null = null;
	if (rules.length) {
		try {
			rasp = (await collectorRead(databaseConfigId, raspHitsQuery(databaseConfigId, now, days), { rules })).map((r) => ({
				layer: "sdk" as const,
				rule: str(r.rule),
				app: str(r.app),
				decision: str(r.decision),
				events: num(r.events),
				lastSeen: str(r.last_seen),
			}));
		} catch (err) {
			if (isMissingTable(err) || isMissingTable((err as { cause?: unknown }).cause)) rasp = [];
			else if (!unavailable.includes("rasp")) unavailable.push("rasp");
		}
	}
	return { edge, edgeHours: TRAFFIC_WINDOW_MS / 3_600_000, rasp, raspDays: days };
}
