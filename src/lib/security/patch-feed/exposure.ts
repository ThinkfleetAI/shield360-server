import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
// SHIELD: per-route request limits.
import type { EdgeLimitKey, EdgeRouteLimits } from "@/lib/platform/edge/request-limits";
import { normalisePackage, type Advisory } from "@/lib/security/rasp/advisories";
import { NEVER_BLOCKS, type RaspAttackType } from "@/lib/security/rasp/types";
import { genericClassesOf, hasClasses, NO_CLASSES, type EdgeClass, type GenericClasses } from "./generic";
import { bundledMatcher, catalogEntries, withUpstreamCves, type AdvisoryOrigin, type ImportedAdvisory, type PackageMatcher } from "./imported";
// SHIELD: virtual patching, OS layer — an OS package advisory gets Edge packs, never SDK rules.
import { isOsEcosystem } from "@/lib/security/os-packages/ecosystems";
import type { SdkPatchRule } from "./types";
import type { OsLayer } from "@/lib/security/os-layer/os-layer";
import { compareIn } from "./versions";
import { isReadyExploit, type MsfSignal } from "./metasploit";
// SHIELD: CVE function guards — the guards of an advisory and what the SDK reports of them.
import { guardsForAdvisory, guardsForPackage, type ExposureGuard } from "./guards";
import { reachOf, reachRank, type GuardReach, type GuardReachRow, type ReachState } from "./guard-reach";

// SHIELD: virtual patching — exposure matching. Which known CVEs (the
// advisories of the effective catalog: bundled plus the CVE protection feed)
// apply to the software this environment actually runs, the virtual patches
// that exist for each (Edge rule packs, SDK virtual-patch rules) and whether
// each is on for each affected app. Pure and browser-safe: the reads are in
// exposure-read.ts, the writes in protect-store.ts.
//
// Assets are apps: the packages each app's SDK reports (shield360_rasp_components,
// app/ecosystem/name/version with when it was seen). Hosts are not matched:
// the host inventory (shield360_collector_ai_software) lists AI apps, IDE
// extensions, MCP servers and installed applications by name and version with
// no package ecosystem, and the advisories are package advisories, so nothing
// there can be matched without a host-software dimension on advisories.
//
// An asset is affected while it reports a vulnerable version. It is fixed when
// a version outside every affected range has been reported for a full report
// interval after the vulnerable one was last seen (the SDKs report at start
// and daily, so a vulnerable process still running would have reported), and
// not seen when the vulnerable version has not been reported for 7 days. An
// exposure is resolved when none of its assets is affected.
//
// The advisories are the bundled catalog and, once the import has run, the
// public OSV.dev advisories for the packages tenants report (imported.ts
// merges the two by alias). Each exposure carries CISA KEV and FIRST EPSS
// for its CVE ids, and a coverage state: patched (a virtual patch exists at
// Edge or in the SDK), generic (its CWE ids map to an attack class the SDK or
// Edge already enforces, generic.ts) or upgrade (only the fixed version
// helps). Versions are compared in each ecosystem's order (versions.ts).

export const REPORT_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** How far back sightings are read: long enough to show what was resolved lately. */
export const EXPOSURE_LOOKBACK_DAYS = 30;

export const PROTECT_LAYERS = ["edge", "sdk"] as const;
export type ProtectLayer = (typeof PROTECT_LAYERS)[number];
export const LAYER_MODES = ["off", "monitor", "block"] as const;
export type LayerMode = (typeof LAYER_MODES)[number];
export const modeRank = (mode: LayerMode): number => LAYER_MODES.indexOf(mode);

/** Where a sighting came from: the app's SDK at runtime, or a code scan's SBOM (code-components.ts). */
export type SightingSource = "runtime" | "code_scan";

/** One package version an app reported, with when it was first and last reported in the window (a code scan: the scan times). No source: runtime. */
export type ComponentSighting = { app: string; ecosystem: string; name: string; version: string; firstSeen: string; lastSeen: string; source?: SightingSource };

export type AssetStatus = "affected" | "fixed" | "not_seen";

/**
 * Why a layer cannot protect this asset. SHIELD: generic protection — no_class: no attack class of the advisory at this layer; no_sdk: the app does not run the SDK
 * (it neither reported this package at runtime nor reports anything at runtime). SHIELD: not_running — only a code scan found it, and no running app has its name.
 */
export type LayerUnavailable = "no_patch" | "not_behind_edge" | "unknown" | "no_class" | "no_sdk" | /** SHIELD: per-route request limits — an Edge instance here does not read them yet. */ "edge_outdated" | "not_running";

/** SHIELD: where an app asset runs: "running" (its SDK reports, Edge serves it, or a running app has its name) or "code_only" (only a code scan found it). Absent: not known (the inventory could not be read, or a record stored before it existed). */
export type AssetDeployment = "running" | "code_only";

export type LayerState = {
	available: boolean;
	reason?: LayerUnavailable;
	/** What the layer does for this asset now. */
	mode: LayerMode;
	/** This screen switched it on (and so may switch it off). */
	viaFlow: boolean;
};

export type ExposureAsset = {
	// SHIELD: virtual patching, OS layer — an OS package's asset is its host or workload (os-layer/os-layer.ts).
	kind: "app" | "host" | "workload";
	name: string;
	ecosystem: string;
	package: string;
	/** The newest vulnerable version reported. */
	version: string;
	/** The fixed release for that version's range; null: none released. */
	fixed: string | null;
	/** A non-vulnerable version reported after it, if any. */
	reportedFixed: string | null;
	firstSeen: string;
	lastSeen: string;
	status: AssetStatus;
	/** Where the vulnerable version was seen (always set by matching; absent in records stored before it existed). */
	sources?: SightingSource[];
	edge: LayerState;
	sdk: LayerState;
	/** SHIELD: generic protection — the advisory's attack classes at each layer for this app (absent in records stored before it existed). */
	generic?: { sdk: GenericLayerState; edge: GenericLayerState; /** SHIELD: per-route request limits — the denial-of-service class at Edge (absent: records stored before it existed). */ limits?: GenericLayerState };
	/** SHIELD: OS packages only — Edge shielding and the controller's runtime containment. */
	os?: OsLayer;
	/** SHIELD: CVE function guards — the guards of this app's package and whether they are on (absent: no guard for the package). */
	guard?: GuardLayerState;
	/** SHIELD: CVE function guards — what the app's SDK reported of those guards (absent: no report). */
	reach?: GuardReach;
	/** SHIELD: the app's SDK reports at runtime (anything, in the last STALE_AFTER_MS), so its checks run for every package it loads, a code scan's included. Absent: unknown. */
	sdkRunning?: boolean;
	/** SHIELD: where the app runs (AssetDeployment). */
	deployment?: AssetDeployment;
};

/** SHIELD: CVE function guards — the guard layer for one app: its guard ids, and whether the record in force holds other guards than the advisory gives now. */
export type GuardLayerState = LayerState & { guards: string[]; stale?: boolean };

/** A layer's generic protection for one app: the classes it would use and what they do now (the weakest of them). */
export type GenericLayerState = LayerState & { sdkClasses: RaspAttackType[]; edgeClasses: EdgeClass[]; /** SHIELD: per-route request limits — the Edge limits the class needs (limits layer only). */ limitKeys?: EdgeLimitKey[] };

export type EdgePatch = { id: string; title?: string; ruleIds: number[]; messages: string[] };
export type SdkPatch = { id: string; title: string; severity: string; matches: string[] };

/** CISA KEV and FIRST EPSS for one CVE id. */
export type CveSignal = { kev: boolean; kevDateAdded: string | null; epss: number | null; epssPercentile: number | null; /** SHIELD: Metasploit Framework modules (metasploit.ts); absent or null when none. */ msf?: MsfSignal | null };

/** SHIELD: CVE function guards — "guarded": a function guard exists for an affected package (between a virtual patch and generic protection). */
export const COVERAGE_STATES = ["patched", "guarded", "generic", "upgrade"] as const;
export type Coverage = (typeof COVERAGE_STATES)[number];

export type Exposure = {
	advisory: string;
	aliases: string[];
	title: string;
	severity: string;
	ecosystem: string;
	packages: string[];
	ranges: [string, string | null][];
	references: string[];
	protections: { edge: EdgePatch[]; sdk: SdkPatch[] };
	assets: ExposureAsset[];
	resolved: boolean;
	firstSeen: string;
	lastSeen: string;
	/** Where the advisory came from: the bundled catalog, OSV.dev, or both (merged by alias). */
	origins: AdvisoryOrigin[];
	/** The imported OSV records behind it and the database each came from (for attribution). */
	osv: { id: string; source: string }[];
	cvss: number | null;
	/** On CISA's Known Exploited Vulnerabilities list (the earliest date any of its CVE ids was added). */
	kev: { dateAdded: string | null } | null;
	/** The highest FIRST EPSS score among its CVE ids. */
	epss: { score: number; percentile: number | null } | null;
	/** SHIELD: an exploit module in the Metasploit Framework for one of its CVE ids (the strongest). Absent when none. */
	metasploit?: MsfSignal | null;
	coverage: Coverage;
	/** SHIELD: generic protection — the advisory's CWE ids and the attack classes they map to (generic.ts). Absent in records stored before it existed. */
	cwe?: string[];
	generic?: GenericClasses;
	/** SHIELD: CVE function guards — the advisory's guards per package (guards.ts). Absent in records stored before it existed. */
	guards?: ExposureGuard[];
	/** SHIELD: CVE function guards — the strongest reachability among its apps (absent: no report). */
	reach?: ReachState;
};

const SEVERITY_ORDER = ["critical", "high", "medium", "low", "info", "unknown"];
const severityRank = (s: string) => {
	const i = SEVERITY_ORDER.indexOf(s.toLowerCase());
	return i < 0 ? SEVERITY_ORDER.length : i;
};

/** The ids an advisory is known by, upper case (SHIELD: OS layer — with the CVE id of an OS distribution's record). */
const idsOf = (a: Advisory) => new Set(withUpstreamCves([a.id, ...a.aliases]).map((x) => x.toUpperCase()));

/** The Edge packs that patch an advisory: its explicit edgePack, or a pack whose CVE is the advisory's id or an alias. */
export function edgePacksFor(advisory: Advisory, packs: EdgeRulePack[]): EdgeRulePack[] {
	const ids = idsOf(advisory);
	return packs.filter((p) => p.id === advisory.edgePack || (!!p.cve && ids.has(p.cve.toUpperCase())));
}

/**
 * The SDK virtual-patch rules for an advisory: its virtualPatch, and every rule naming its id or an alias. Example rules never.
 * SHIELD: virtual patching, OS layer — never for an OS package: no SDK runs inside an OS library, so a rule for the same CVE
 * in a language package would say "patched" where nothing enforces it.
 */
export function sdkRulesFor(advisory: Advisory, rules: SdkPatchRule[]): SdkPatchRule[] {
	if (isOsEcosystem(advisory.ecosystem)) return [];
	const ids = idsOf(advisory);
	return rules.filter((r) => !r.example && (r.id === advisory.virtualPatch || (Array.isArray(r.cves) && r.cves.some((c) => ids.has(String(c).toUpperCase())))));
}

/** A SecRule's rule id and message, for people. */
function packRuleInfo(rule: string): { id: number | null; msg: string } {
	const id = /(?:^|[,"'\s])id:(\d+)/.exec(rule);
	const msg = /msg:'([^']{1,200})'/.exec(rule);
	return { id: id ? Number(id[1]) : null, msg: msg ? msg[1] : "" };
}

export function edgePatchOf(pack: EdgeRulePack): EdgePatch {
	const info = pack.rules.map(packRuleInfo);
	return {
		id: pack.id,
		...(pack.title ? { title: pack.title } : {}),
		ruleIds: info.map((i) => i.id).filter((n): n is number => n !== null),
		messages: info.map((i) => i.msg).filter(Boolean),
	};
}

/** What an SDK rule's conditions look at, in short: "method equals POST", "header:next-action present". */
export function sdkPatchOf(rule: SdkPatchRule): SdkPatch {
	const match = Array.isArray(rule.match) ? (rule.match as Record<string, unknown>[]) : [];
	const matches = match.slice(0, 10).map((c) => {
		const target = String(c.target ?? "");
		const op = String(c.op ?? "");
		const values = Array.isArray(c.values) ? (c.values as unknown[]).map(String).slice(0, 5).join(", ") : typeof c.value === "string" ? c.value : "";
		return [target, op.replace(/_/g, " "), values].filter(Boolean).join(" ").slice(0, 200);
	});
	return { id: rule.id, title: rule.title, severity: rule.severity, matches };
}

const time = (s: string) => {
	const t = Date.parse(s.includes("T") || s.endsWith("Z") ? s : `${s.replace(" ", "T")}Z`);
	return Number.isFinite(t) ? t : 0;
};
const iso = (ms: number) => new Date(ms).toISOString();

/** Of two versions, the newer in the ecosystem's order; a version that does not parse loses. */
const newerIn = (ecosystem: string) => (a: string, b: string) => ((compareIn(ecosystem, a, b) ?? -1) >= 0 ? a : b);

type Cut = Omit<ExposureAsset, "edge" | "sdk">;

/**
 * One app's state for one advisory and package: affected, fixed or not seen,
 * from every version of that package the app reported. null when it never
 * reported a vulnerable version.
 */
export function assetOf(app: string, advisory: Advisory, pkg: string, sightings: ComponentSighting[], now: Date): Cut | null {
	return assetOfMatcher(app, advisory.ecosystem, bundledMatcher(advisory, pkg), pkg, sightings, now);
}

/** assetOf for any matcher (a bundled advisory's ranges, or imported OSV ranges). */
export function assetOfMatcher(app: string, ecosystem: string, matcher: Pick<PackageMatcher, "affects" | "fixedFor">, pkg: string, sightings: ComponentSighting[], now: Date): Cut | null {
	const vulnerable = sightings.filter((s) => matcher.affects(s.version));
	if (!vulnerable.length) return null;
	const newer = newerIn(ecosystem);
	const safe = sightings.filter((s) => !vulnerable.includes(s) && compareIn(ecosystem, s.version, s.version) !== null);
	const vulnLast = Math.max(...vulnerable.map((s) => time(s.lastSeen)));
	const vulnFirst = Math.min(...vulnerable.map((s) => time(s.firstSeen)));
	const version = vulnerable.map((s) => s.version).reduce(newer);
	const after = safe.filter((s) => time(s.lastSeen) - vulnLast >= REPORT_INTERVAL_MS);
	const reportedFixed = after.length ? after.map((s) => s.version).reduce(newer) : null;
	// A code scan's components are its target's latest scan: they do not go stale with time, only with the next scan.
	const inCode = vulnerable.some((s) => s.source === "code_scan");
	const status: AssetStatus = reportedFixed ? "fixed" : !inCode && now.getTime() - vulnLast >= STALE_AFTER_MS ? "not_seen" : "affected";
	const sources = Array.from(new Set(vulnerable.map((s) => s.source ?? "runtime"))).sort() as SightingSource[];
	return {
		kind: "app",
		name: app,
		ecosystem,
		package: pkg,
		version,
		fixed: matcher.fixedFor(version),
		reportedFixed,
		firstSeen: iso(vulnFirst),
		lastSeen: iso(vulnLast),
		status,
		sources,
	};
}

const NO_LAYER: LayerState = { available: false, reason: "unknown", mode: "off", viaFlow: false };

export type Catalog = {
	advisories: Advisory[];
	packs: EdgeRulePack[];
	sdkRules: SdkPatchRule[];
	/** Public advisories imported from OSV.dev for the packages reported here (import-run.ts). */
	imported?: ImportedAdvisory[];
	/** KEV and EPSS per CVE id, upper case. */
	signals?: Record<string, CveSignal>;
};

const strongerMsf = (a: MsfSignal, b: MsfSignal) => (Number(isReadyExploit(a)) - Number(isReadyExploit(b)) || (a.bestRank ?? -1) - (b.bestRank ?? -1) || Number(a.noLogin) - Number(b.noLogin) || a.modules - b.modules) > 0;

/** KEV and EPSS for an advisory: KEV when any of its CVE ids is listed, the highest EPSS among them. */
export function signalsFor(ids: string[], signals: Record<string, CveSignal> = {}): Pick<Exposure, "kev" | "epss" | "metasploit"> {
	let kev: Exposure["kev"] = null;
	let epss: Exposure["epss"] = null;
	let metasploit: MsfSignal | undefined;
	for (const id of Array.from(new Set(ids.map((i) => i.toUpperCase())))) {
		const s = signals[id];
		if (!s) continue;
		if (s.kev && (!kev || (s.kevDateAdded && (!kev.dateAdded || s.kevDateAdded < kev.dateAdded)))) kev = { dateAdded: s.kevDateAdded };
		if (s.epss !== null && (!epss || s.epss > epss.score)) epss = { score: s.epss, percentile: s.epssPercentile };
		if (s.msf && s.msf.modules > 0 && (!metasploit || strongerMsf(s.msf, metasploit))) metasploit = s.msf;
	}
	return metasploit ? { kev, epss, metasploit } : { kev, epss };
}

/**
 * Whether a generic protection (an attack class the SDK or Edge already
 * enforces) covers an exposure: its CWE ids map to one in its ecosystem
 * (generic.ts says which and why).
 */
export function hasGenericCoverage(exposure: Pick<Exposure, "ecosystem" | "cwe">): boolean {
	return hasClasses(genericClassesOf(exposure.cwe, exposure.ecosystem));
}

export function coverageOf(exposure: Pick<Exposure, "ecosystem" | "protections" | "cwe" | "guards">): Coverage {
	if (exposure.protections.edge.length || exposure.protections.sdk.length) return "patched";
	// SHIELD: CVE function guards — a guard on the package's vulnerable function.
	if (exposure.guards?.length) return "guarded";
	return hasGenericCoverage(exposure) ? "generic" : "upgrade";
}

/** Open first; then known exploited, the higher EPSS, the higher CVSS, the worse severity. */
export function compareExposures(a: Exposure, b: Exposure): number {
	return (
		Number(a.resolved) - Number(b.resolved) ||
		Number(!!b.kev) - Number(!!a.kev) ||
		(b.epss?.score ?? -1) - (a.epss?.score ?? -1) ||
		(b.cvss ?? -1) - (a.cvss ?? -1) ||
		severityRank(a.severity) - severityRank(b.severity) ||
		a.advisory.localeCompare(b.advisory)
	);
}

export type CoverageSummary = Record<Coverage, number> & { total: number };

/** Open exposures by coverage state, for one environment. */
export function coverageSummary(exposures: Exposure[]): CoverageSummary {
	const out: CoverageSummary = { patched: 0, guarded: 0, generic: 0, upgrade: 0, total: 0 };
	for (const e of exposures) {
		if (e.resolved) continue;
		out[e.coverage] += 1;
		out.total += 1;
	}
	return out;
}

/** Every advisory that applies to a reported package, with its affected apps (layer state not filled in yet). */
export function matchExposures(sightings: ComponentSighting[], catalog: Catalog, now: Date): Exposure[] {
	// ecosystem + normalised package → sightings
	const byPackage = new Map<string, ComponentSighting[]>();
	for (const s of sightings) {
		const key = `${s.ecosystem}\u0000${normalisePackage(s.ecosystem, s.name)}`;
		const list = byPackage.get(key);
		if (list) list.push(s);
		else byPackage.set(key, [s]);
	}
	const out: Exposure[] = [];
	for (const entry of catalogEntries(catalog.advisories, catalog.imported ?? [])) {
		const advisory = entry.advisory;
		const assets: ExposureAsset[] = [];
		for (const matcher of entry.matchers) {
			const list = byPackage.get(`${advisory.ecosystem}\u0000${matcher.name}`);
			if (!list) continue;
			const byApp = new Map<string, ComponentSighting[]>();
			for (const s of list) {
				const own = byApp.get(s.app);
				if (own) own.push(s);
				else byApp.set(s.app, [s]);
			}
			for (const [app, own] of Array.from(byApp.entries())) {
				const cut = assetOfMatcher(app, advisory.ecosystem, matcher, own[0].name, own, now);
				if (cut) assets.push({ ...cut, edge: NO_LAYER, sdk: NO_LAYER });
			}
		}
		if (!assets.length) continue;
		assets.sort((a, b) => a.name.localeCompare(b.name) || a.package.localeCompare(b.package));
		const protections = { edge: edgePacksFor(advisory, catalog.packs).map(edgePatchOf), sdk: sdkRulesFor(advisory, catalog.sdkRules).map(sdkPatchOf) };
		const base = {
			advisory: advisory.id,
			aliases: advisory.aliases,
			title: advisory.title,
			severity: advisory.severity,
			ecosystem: advisory.ecosystem,
			packages: advisory.packages,
			ranges: advisory.ranges,
			references: advisory.references,
			protections,
			cwe: advisory.cwe ?? [],
			generic: genericClassesOf(advisory.cwe, advisory.ecosystem, advisory.title),
			// SHIELD: CVE function guards — deterministic, from the curated map and OSV's named functions.
			guards: guardsForAdvisory(advisory),
		};
		out.push({
			...base,
			assets,
			resolved: assets.every((a) => a.status !== "affected"),
			firstSeen: iso(Math.min(...assets.map((a) => time(a.firstSeen)))),
			lastSeen: iso(Math.max(...assets.map((a) => time(a.lastSeen)))),
			origins: entry.origins,
			osv: entry.osv,
			cvss: entry.cvss,
			...signalsFor([advisory.id, ...advisory.aliases], catalog.signals),
			coverage: coverageOf(base),
		});
	}
	return out.sort(compareExposures);
}

// ---------------------------------------------------------------- layer state

/** Whether an Edge pack is on: the rules engine's override, else the WAF settings. */
export function packOn(id: string, rulePacks: string[], overrides: Record<string, boolean>): boolean {
	return overrides[id] ?? rulePacks.includes(id);
}

/**
 * SHIELD: virtual patching — what one pack that is on does on routes in
 * `routes` mode: a monitor pack never blocks; any other follows the routes
 * (cli/internal/edge/pack_modes.go).
 */
export function packModeOn(routes: LayerMode, packMode: "monitor" | "block" | undefined): LayerMode {
	return routes === "block" && packMode === "monitor" ? "monitor" : routes;
}

/** SHIELD: generic protection — the flow layer that switches an app's RASP attack classes on (generic.ts); recorded beside edge and sdk. */
export const GENERIC_SDK_LAYER = "sdk_class" as const;
/** SHIELD: per-route request limits — the flow layer that switches an app's Edge request limits on (generic.ts LIMIT_MAPPINGS). */
export const LIMITS_LAYER = "edge_limits" as const;
/** SHIELD: CVE function guards — the flow layer that hands an app the advisory's function guards (guards.ts), in monitor. */
export const SDK_GUARD_LAYER = "sdk_guard" as const;
export type FlowLayer = ProtectLayer | typeof GENERIC_SDK_LAYER | typeof LIMITS_LAYER | typeof SDK_GUARD_LAYER;

/** Active flow records, keyed by advisory, asset and layer. */
export type FlowRecord = { advisory: string; asset: string; layer: FlowLayer; mode: "monitor" | "block"; previous: unknown };
export const flowKey = (advisory: string, asset: string, layer: string) => JSON.stringify([advisory, asset, layer]);

export type LayerContext = {
	/** null: the Edge settings could not be read. */
	edge: {
		rulePacks: string[];
		overrides: Record<string, boolean>;
		/** SHIELD: virtual patching — the rules engine's pack modes (absent: every pack follows its routes). */
		packModes?: Record<string, "monitor" | "block">;
		/** The Edge routes each app is served on (SHIELD: Edge's app names and, from traces, the services behind each route). */
		appRoutes: Record<string, string[]>;
		/** A route's WAF mode: a pack blocks only where the route's WAF blocks. */
		routeMode: (route: string) => "monitor" | "block" | "off" | null;
		/** SHIELD: generic protection — every rule of the class is excluded on the route (WAF exclusions and the rules engine's allow rules, route wide). Absent: none are. */
		classExcluded?: (route: string, cls: EdgeClass) => boolean;
		/** SHIELD: per-route request limits — a route's limits as Edge gets them from the console ("*" then its own). Absent: none. */
		routeLimits?: (route: string) => EdgeRouteLimits;
		/** SHIELD: per-route request limits — every recent Edge instance of the environment reads them (false: some do not; absent: unknown, treated as false). */
		limitsSupported?: boolean;
	} | null;
	/** An app's virtual_patch mode as its SDK gets it; null: RASP settings could not be read. */
	sdkMode: ((app: string) => LayerMode) | null;
	/** SHIELD: generic protection — an app's mode for one RASP attack type as its SDK gets it; null or absent: RASP settings could not be read. */
	sdkAttackMode?: ((app: string, type: RaspAttackType) => LayerMode) | null;
	flows: Map<string, FlowRecord>;
	/** SHIELD: the apps whose SDK reports at runtime; null or absent: unknown (then only a runtime sighting counts). */
	sdkApps?: Set<string> | null;
	/** SHIELD: every app seen running (SDK, Edge or RASP activity); null or absent: unknown (no asset is then called code only). */
	runningApps?: Set<string> | null;
};

/** What Edge does for one app with these packs: off unless a pack is on, then as the app's routes' WAF mode. */
export function edgeStateOf(exposure: Exposure, app: string, ctx: LayerContext): LayerState {
	const viaFlow = ctx.flows.has(flowKey(exposure.advisory, app, "edge"));
	if (!exposure.protections.edge.length) return { available: false, reason: "no_patch", mode: "off", viaFlow };
	if (!ctx.edge) return { ...NO_LAYER, viaFlow };
	const edge = ctx.edge;
	const routes = edge.appRoutes[app] ?? [];
	if (!routes.length) return { available: false, reason: "not_behind_edge", mode: "off", viaFlow };
	const on = exposure.protections.edge.filter((p) => packOn(p.id, edge.rulePacks, edge.overrides));
	if (!on.length) return { available: true, mode: "off", viaFlow };
	// SHIELD: virtual patching — the strongest of the packs that are on, each in its own mode.
	const appMode = routesMode(routes, edge.routeMode);
	const modes = on.map((p) => packModeOn(appMode, edge.packModes?.[p.id]));
	return { available: true, mode: modes.reduce((a, b) => (modeRank(b) > modeRank(a) ? b : a)), viaFlow };
}

/**
 * The strongest WAF mode among an app's routes. SHIELD: virtual patching — a
 * route the console sets no WAF mode for (null: the instance's own edge.yaml
 * decides) counts as monitor, the mode Edge's WAF runs in unless its file says
 * block (cli/internal/edge/waf.go normalize), as the rules engine counts it
 * (report only, compile.ts edge_waf_local). Counting it as off showed a pack
 * switched on from Known CVEs as Off, so the patch never appeared set.
 */
export function routesMode(routes: string[], routeMode: (route: string) => "monitor" | "block" | "off" | null): LayerMode {
	const modes = routes.map((route) => routeMode(route) ?? "monitor");
	if (modes.includes("block")) return "block";
	if (modes.includes("monitor")) return "monitor";
	return "off";
}

export function sdkStateOf(exposure: Exposure, asset: string | Pick<ExposureAsset, "name" | "sources" | "sdkRunning">, ctx: LayerContext): LayerState {
	const app = typeof asset === "string" ? asset : asset.name;
	const viaFlow = ctx.flows.has(flowKey(exposure.advisory, app, "sdk"));
	if (!exposure.protections.sdk.length) return { available: false, reason: "no_patch", mode: "off", viaFlow };
	// SHIELD: an SDK patch needs the SDK in the app; said only when which apps run it is known.
	if (typeof asset !== "string" && ctx.sdkApps && !sdkCovers(asset)) return { available: false, reason: "no_sdk", mode: "off", viaFlow };
	if (!ctx.sdkMode) return { ...NO_LAYER, viaFlow };
	return { available: true, mode: ctx.sdkMode(app), viaFlow };
}

/** The weakest of some modes (off when none). */
export function weakestMode(modes: LayerMode[]): LayerMode {
	return modes.length ? modes.reduce((a, b) => (modeRank(b) < modeRank(a) ? b : a)) : "off";
}

/** What an app's SDK does for these classes: the weakest of the classes that can block (XSS only reports), else of all. */
export function sdkClassesMode(types: RaspAttackType[], modeOf: (type: RaspAttackType) => LayerMode): LayerMode {
	const blocking = types.filter((t) => !NEVER_BLOCKS.has(t));
	return weakestMode((blocking.length ? blocking : types).map(modeOf));
}

/**
 * SHIELD: whether the app's SDK runs for this asset: it reported the package at
 * runtime, or (a code scan found the package) the app's SDK reports at runtime
 * at all, so its attack-class checks and guards run whatever packages it loads.
 * The one test every layer, the protect action, automatic protection and
 * promotion use.
 */
export const sdkCovers = (asset: Pick<ExposureAsset, "sources" | "sdkRunning">) => (asset.sources ?? ["runtime"]).includes("runtime") || asset.sdkRunning === true;
const sdkReports = sdkCovers;

/**
 * SHIELD: virtual patching, OS layer — an asset an Edge pack can protect: an app, or the workload an OS package runs in
 * (its Edge routes found by its name, as Edge shielding finds them, os-layer/edge-shield.ts). Never a host target: a
 * node's listeners are no one app's, and none of its Edge routes can be told apart.
 */
export const isEdgeAsset = (asset: Pick<ExposureAsset, "kind">) => asset.kind === "app" || asset.kind === "workload";

/**
 * SHIELD: generic protection — the SDK side for one app: available when the
 * advisory has an SDK class in its ecosystem, the app runs the SDK (sdkCovers:
 * a code scan alone with no SDK in the app says nothing runs) and the RASP
 * settings could be read; its mode is the weakest of the classes.
 */
export function genericSdkStateOf(exposure: Exposure, asset: Pick<ExposureAsset, "name" | "sources" | "sdkRunning">, ctx: LayerContext): GenericLayerState {
	const classes = exposure.generic ?? NO_CLASSES;
	const viaFlow = ctx.flows.has(flowKey(exposure.advisory, asset.name, GENERIC_SDK_LAYER));
	const base = { sdkClasses: classes.sdk, edgeClasses: [] as EdgeClass[], viaFlow };
	if (!classes.sdk.length) return { ...base, available: false, reason: "no_class", mode: "off" };
	if (!sdkReports(asset)) return { ...base, available: false, reason: "no_sdk", mode: "off" };
	const modeOf = ctx.sdkAttackMode;
	if (!modeOf) return { ...base, available: false, reason: "unknown", mode: "off" };
	return { ...base, available: true, mode: sdkClassesMode(classes.sdk, (t) => modeOf(asset.name, t)) };
}

/**
 * SHIELD: generic protection — the Edge side for one app: available when the
 * advisory has an Edge class and the app is served on Edge routes; its mode is
 * the strongest WAF mode among the routes where none of the classes is
 * wholly excluded (CRS scores every group together, so a route's WAF mode is
 * each class's mode there). Edge has no per-class switch, so this is never
 * switched from Known CVEs (viaFlow is always false).
 */
export function genericEdgeStateOf(exposure: Exposure, app: string, ctx: LayerContext): GenericLayerState {
	const classes = exposure.generic ?? NO_CLASSES;
	const base = { sdkClasses: [] as RaspAttackType[], edgeClasses: classes.edge, viaFlow: false };
	if (!classes.edge.length) return { ...base, available: false, reason: "no_class", mode: "off" };
	if (!ctx.edge) return { ...base, available: false, reason: "unknown", mode: "off" };
	const edge = ctx.edge;
	const routes = edge.appRoutes[app] ?? [];
	if (!routes.length) return { ...base, available: false, reason: "not_behind_edge", mode: "off" };
	const excluded = edge.classExcluded ?? (() => false);
	const open = routes.filter((route) => classes.edge.every((c) => !excluded(route, c)));
	return { ...base, available: true, mode: routesMode(open, edge.routeMode) };
}

/** SHIELD: per-route request limits — what a set of limits does on some routes: the weakest mode of any of them on any route. */
export function limitsModeOn(keys: readonly EdgeLimitKey[], routes: string[], routeLimits: (route: string) => EdgeRouteLimits): LayerMode {
	if (!keys.length || !routes.length) return "off";
	return weakestMode(routes.map((route) => weakestMode(keys.map((k) => routeLimits(route)[k]?.mode ?? "off"))));
}

/**
 * SHIELD: per-route request limits — the denial-of-service class at Edge for
 * one app: available when the advisory has one (generic.ts LIMIT_MAPPINGS),
 * the app is served on Edge routes and every recent Edge instance reads
 * limits; its mode is the weakest of the class's limits on the app's routes
 * (a route without them is a way in), so the class is claimed only where all
 * of them are on.
 */
export function genericLimitsStateOf(exposure: Exposure, app: string, ctx: LayerContext): GenericLayerState {
	const keys = exposure.generic?.limits ?? [];
	const viaFlow = ctx.flows.has(flowKey(exposure.advisory, app, LIMITS_LAYER));
	const base = { sdkClasses: [] as RaspAttackType[], edgeClasses: [] as EdgeClass[], limitKeys: keys, viaFlow };
	if (!keys.length) return { ...base, available: false, reason: "no_class", mode: "off" };
	if (!ctx.edge) return { ...base, available: false, reason: "unknown", mode: "off" };
	const routes = ctx.edge.appRoutes[app] ?? [];
	if (!routes.length) return { ...base, available: false, reason: "not_behind_edge", mode: "off" };
	if (!ctx.edge.limitsSupported) return { ...base, available: false, reason: "edge_outdated", mode: "off" };
	return { ...base, available: true, mode: limitsModeOn(keys, routes, ctx.edge.routeLimits ?? (() => ({}))) };
}

/** SHIELD: CVE function guards — the guard ids a record holds (protect-store.ts keeps them in `previous.guards`). */
export function recordGuardIds(previous: unknown): string[] {
	const g = previous && typeof previous === "object" ? (previous as { guards?: unknown }).guards : null;
	return Array.isArray(g) ? g.map((r) => (r && typeof r === "object" ? (r as { id?: unknown }).id : null)).filter((id): id is string => typeof id === "string") : [];
}

/**
 * SHIELD: CVE function guards — the guard layer for one app: undefined when no
 * guard exists for its package; available when its SDK reports the package at
 * runtime and the RASP settings could be read. A guard reaches the SDK only
 * while its record is in force, and never blocks: its mode is the app's
 * virtual_patch mode (which caps guards), at most monitor.
 */
export function guardStateOf(exposure: Exposure, asset: Pick<ExposureAsset, "name" | "ecosystem" | "package" | "sources" | "sdkRunning">, ctx: LayerContext): GuardLayerState | undefined {
	const guards = guardsForPackage(exposure.guards, asset.ecosystem, asset.package).map((g) => g.id);
	if (!guards.length) return undefined;
	const flow = ctx.flows.get(flowKey(exposure.advisory, asset.name, SDK_GUARD_LAYER));
	const base = { guards, viaFlow: !!flow };
	if (!sdkReports(asset)) return { ...base, available: false, reason: "no_sdk", mode: "off" };
	if (!ctx.sdkMode) return { ...base, available: false, reason: "unknown", mode: "off" };
	if (!flow) return { ...base, available: true, mode: "off" };
	const held = recordGuardIds(flow.previous);
	const stale = held.length !== guards.length || guards.some((id) => !held.includes(id));
	return { ...base, available: true, mode: weakestMode([ctx.sdkMode(asset.name), "monitor"]), ...(stale ? { stale } : {}) };
}

/**
 * SHIELD: where an app asset runs: running when its SDK covers it, Edge serves
 * it or a running app has its name; code only when none of these and which apps
 * run is known; undefined otherwise.
 */
export function deploymentOf(asset: Pick<ExposureAsset, "name" | "kind" | "sources" | "sdkRunning">, ctx: Pick<LayerContext, "edge" | "runningApps">): AssetDeployment | undefined {
	if (asset.kind !== "app") return undefined;
	if (sdkCovers(asset) || (ctx.edge?.appRoutes[asset.name]?.length ?? 0) > 0 || ctx.runningApps?.has(asset.name)) return "running";
	return ctx.runningApps ? "code_only" : undefined;
}

/** SHIELD: a code-only asset's layers say "not running", never "not behind Edge" or "no SDK": nothing runs to put behind either. */
function notRunning<S extends LayerState>(state: S): S {
	return state.reason === "not_behind_edge" || state.reason === "no_sdk" ? { ...state, reason: "not_running" } : state;
}

/** SHIELD: an asset that only a code scan found and that matches no running app. */
export const isCodeOnly = (asset: Pick<ExposureAsset, "deployment">) => asset.deployment === "code_only";

/**
 * SHIELD: the exposures without their code-only assets (an exposure left with
 * none drops out; resolved is worked out again over the assets left), and the
 * code-only assets that were taken out. Never changes what is stored.
 */
export function splitCodeOnly(exposures: Exposure[]): { running: Exposure[]; codeOnly: { advisory: string; asset: ExposureAsset }[] } {
	const codeOnly: { advisory: string; asset: ExposureAsset }[] = [];
	const running = exposures.flatMap((e) => {
		const kept = e.assets.filter((a) => {
			if (!isCodeOnly(a)) return true;
			codeOnly.push({ advisory: e.advisory, asset: a });
			return false;
		});
		if (kept.length === e.assets.length) return [e];
		return kept.length ? [{ ...e, assets: kept, resolved: kept.every((a) => a.status !== "affected") }] : [];
	});
	return { running, codeOnly };
}

/** The exposures with each asset's Edge and SDK state filled in. */
export function withLayerState(exposures: Exposure[], ctx: LayerContext): Exposure[] {
	return exposures.map((e) => {
		const assets = e.assets.map((cut) => {
			// SHIELD: the app's SDK runs (it reports anything at runtime).
			const a = ctx.sdkApps ? { ...cut, sdkRunning: ctx.sdkApps.has(cut.name) } : cut;
			const deployment = deploymentOf(a, ctx);
			const fix = deployment === "code_only" ? notRunning : <S extends LayerState>(s: S) => s;
			// SHIELD: CVE function guards.
			const guard = guardStateOf(e, a, ctx);
			const limits = e.generic?.limits?.length ? { limits: fix(genericLimitsStateOf(e, a.name, ctx)) } : {};
			return {
				...a,
				edge: fix(edgeStateOf(e, a.name, ctx)),
				sdk: fix(sdkStateOf(e, a, ctx)),
				generic: { sdk: fix(genericSdkStateOf(e, a, ctx)), edge: fix(genericEdgeStateOf(e, a.name, ctx)), ...limits },
				...(guard ? { guard: fix(guard) } : {}),
				...(deployment ? { deployment } : {}),
			};
		});
		// SHIELD: per-route request limits — a denial-of-service CVE is generic, not upgrade, only while its limits are on for an affected app.
		const limitsOn = e.coverage === "upgrade" && assets.some((a) => a.status === "affected" && a.generic.limits?.available && a.generic.limits.mode !== "off");
		return { ...e, assets, ...(limitsOn ? { coverage: "generic" as const } : {}) };
	});
}

/**
 * SHIELD: CVE function guards — each app's reachability for its package's
 * guards (from what its SDK reported, guard-reach.ts), and the exposure's
 * strongest. Never changes `resolved` or an asset's status: a function not
 * called is not a fixed CVE.
 */
export function withReach(exposures: Exposure[], rows: GuardReachRow[], now: Date): Exposure[] {
	if (!rows.length) return exposures;
	return exposures.map((e) => {
		let best: ReachState | undefined;
		const assets = e.assets.map((a) => {
			const ids = guardsForPackage(e.guards, a.ecosystem, a.package).map((g) => g.id);
			const reach = ids.length ? reachOf(rows, a.name, ids, now, REPORT_INTERVAL_MS) : null;
			if (!reach) return a;
			if (a.status === "affected" && (best === undefined || reachRank(reach.state) < reachRank(best))) best = reach.state;
			return { ...a, reach };
		});
		return best ? { ...e, assets, reach: best } : { ...e, assets };
	});
}
