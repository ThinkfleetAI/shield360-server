"use client";

/**
 * SHIELD: virtual patching — Security → Application security → Known CVEs.
 *
 * Which known CVEs apply to the package versions this environment's apps
 * actually run (the advisories of the CVE protection catalog, matched against
 * what each app's SDK reports), the fixed version, and the virtual patches
 * that exist for each at Edge (rule packs) and in the SDK (virtual-patch
 * rules), with what each does for each app now. "Protect" switches a patch on
 * in monitor first; block asks to confirm. Protection switched on here is
 * retired by itself once every affected app reports a fixed version. Click a
 * row for the advisory: references, ranges, every affected app, the rules
 * and what they match, and their recent matches.
 *
 * SHIELD: generic protection — a CVE with no patch of its own is often an
 * attack class the SDK or Edge already enforces (its CWE ids, generic.ts).
 * Each row offers one "Protect" on the best layer available (a patch for the
 * CVE, then the SDK's checks for the class, then Edge's WAF, shown only) and
 * says what it turns on before it is confirmed (protect-choice.ts).
 *
 * The advisories are the bundled catalog plus, once the daily import has run,
 * the public OSV.dev advisories for the packages apps report. The server
 * sorts known exploited (CISA KEV) first, then by EPSS, then CVSS; filters
 * narrow by KEV, coverage (virtual patch / generic / upgrade needed) and
 * severity. A coverage summary counts the open CVEs of this environment.
 *
 * Presentation only: the server checks every permission, the change freeze
 * and change control again on each action.
 */

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import IntermediateState from "@/components/(playground)/intermediate-state";
import GenerateCveReportButton from "@/components/(playground)/reports/generate-report-button";
import PatchDraftButton from "./patch-draft";
// SHIELD: virtual patching, OS layer — Edge shielding and runtime containment of an OS package's host or workload.
import OsLayerCell from "./os-layer-cell";
// SHIELD: virtual patching — automatic protection.
import AutoProtect, { type AutoProtectView } from "./auto-protect";
// SHIELD: virtual patching — automatic promotion to block, opt-in.
import AutoPromote, { type AutoPromoteView } from "./auto-promote";
// SHIELD: virtual patching — effectiveness: attempts per protected row.
import AttemptsCell from "./attempts";
import type { AttemptsView } from "@/lib/security/patch-feed/effectiveness";
// SHIELD: virtual patching — verification: proof the patch sees its own exploit.
import VerifyCell, { protectionsOnApp, type VerificationData } from "./verify";
import { Tile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { osEcosystemLabel } from "@/lib/security/os-packages/ecosystems";
import type { EdgeLimitKey } from "@/lib/platform/edge/request-limits";
import {
	COVERAGE_STATES,
	GENERIC_SDK_LAYER,
	// SHIELD: code-scan targets no running app matches.
	isCodeOnly,
	LIMITS_LAYER,
	SDK_GUARD_LAYER,
	splitCodeOnly,
	type Coverage,
	type Exposure,
	type ExposureAsset,
	type FlowLayer,
	type GenericLayerState,
	type LayerMode,
	type LayerState,
} from "@/lib/security/patch-feed/exposure";
import { classesCanBlock, type EdgeClass } from "@/lib/security/patch-feed/generic";
// SHIELD: CVE function guards — the guard layer and reachability of a row.
import GuardCell, { guardFunctions } from "./guard-cell";
import { protectChoice } from "@/lib/security/patch-feed/protect-choice";
import type { ExposureDetail, ExposureList, FeedSetup } from "@/lib/security/patch-feed/exposure-read";
import { getDatabaseConfigList, getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
// SHIELD: Known CVEs by fix, faceted list sidebar and indicator enrichment links.
import KnownCvesByFix from "./by-fix";
import FacetSidebar, { type FacetSidebarGroup } from "@/components/common/facet-sidebar";
import IndicatorLinks from "@/components/common/indicator-links";
import { facetCounts, filterByFacets, RECENT_VALUE, toggleFacet } from "@/lib/ui/facets";
import { exposureFacets, KEV_VALUE, type ExposureFacetKey } from "@/lib/security/patch-feed/exposure-facets";

export const KNOWN_CVES_API = "/api/security/virtual-patching";

type Access = { canManage: boolean; canManageEdge: boolean; freeze: { inForce: boolean; stopsYou: boolean; reason: string; endsAt: string | null }; commentMode: "off" | "optional" | "required"; requireApproval: boolean };
export type KnownCvesData = ExposureList & Access & { auto?: AutoProtectView; promote?: AutoPromoteView; attempts?: AttemptsView | null; verification?: VerificationData };
type Load = { state: "loading" } | { state: "forbidden" } | { state: "error" } | { state: "ready"; data: KnownCvesData };
type DetailLoad = { state: "loading" } | { state: "error" } | { state: "ready"; data: ExposureDetail };
type Pending = { advisory: string; asset: string; layer: FlowLayer; mode: LayerMode; what?: string };

const MUTED = "text-stone-500 dark:text-stone-400";
const BADGE = "inline-flex rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";
const SEVERITY_TONE: Record<string, string> = {
	critical: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	high: "bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	medium: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
};
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";
const MODE_TONE: Record<LayerMode, string> = {
	off: NEUTRAL,
	monitor: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	block: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
};

const COVERAGE_TONE: Record<Coverage, string> = {
	patched: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	guarded: "bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900",
	generic: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	upgrade: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
};
const KEV_TONE = "bg-red-600 text-white ring-red-700 dark:bg-red-700 dark:ring-red-600";
const SELECT = "h-7 rounded-md border border-stone-300 bg-white px-2 text-xs dark:border-stone-700 dark:bg-stone-950";
const SEVERITY_FILTERS = ["critical", "high", "medium", "low", "unknown"];

/** The fixed releases the affected apps need, for the coverage cell of an upgrade. */
const fixedOf = (e: Exposure) => Array.from(new Set(e.assets.filter((a) => a.status === "affected").map((a) => a.fixed))).filter((f): f is string => !!f);

function Signals({ e }: { e: Exposure }) {
	const m = getMessage();
	if (!e.kev && !e.epss && !e.metasploit && e.cvss === null) return null;
	return (
		<div className="mt-1 flex flex-wrap items-center gap-1">
			{e.kev ? <span className={`${BADGE} ${KEV_TONE}`}>{m.KCVE_KEV_BADGE}</span> : null}
			{/* SHIELD: virtual patching — Metasploit exploit module */}
			{e.metasploit ? (
				<span className={`${BADGE} ${NEUTRAL}`} title={m.KCVE_MSF_SOURCE}>
					{m.KCVE_MSF_BADGE(e.metasploit.bestRank, e.metasploit.noLogin)}
				</span>
			) : null}
			{e.epss ? <span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_EPSS(e.epss.score)}</span> : null}
			{e.cvss !== null ? <span className={`${BADGE} ${NEUTRAL}`}>{m.KCVE_CVSS(e.cvss)}</span> : null}
		</div>
	);
}

function CoverageCell({ e }: { e: Exposure }) {
	const m = getMessage();
	const fixed = fixedOf(e);
	return (
		<div className="flex flex-col gap-1">
			<span className={`${BADGE} ${COVERAGE_TONE[e.coverage]}`}>{m.KCVE_COVERAGE_LABEL[e.coverage]}</span>
			{e.coverage === "upgrade" ? <span className={MUTED}>{fixed.length ? m.KCVE_UPGRADE_TO(fixed.join(", ")) : m.KCVE_UPGRADE_NO_FIX}</span> : null}
		</div>
	);
}

/** SHIELD: generic protection — the class names, for people. */
const sdkClassNames = (types: string[]) => getMessage().KCVE_CLASSES(types.map((t) => getMessage().RASP_ATTACK_LABELS[t] ?? t));
const edgeClassNames = (classes: EdgeClass[]) => getMessage().KCVE_CLASSES(classes.map((c) => getMessage().KCVE_EDGE_CLASS(c.group, c.rules)));
/** SHIELD: per-route request limits — the limit names, for people. */
const limitNames = (keys: EdgeLimitKey[]) => getMessage().KCVE_CLASSES(keys.map((k) => getMessage().EDGE_LIMIT_LABELS[k] ?? k));

/** What a protect action turns on, for the confirmation. */
function whatOf(e: Exposure, a: ExposureAsset, layer: FlowLayer): string {
	if (layer === GENERIC_SDK_LAYER) return sdkClassNames(a.generic?.sdk.sdkClasses ?? e.generic?.sdk ?? []);
	if (layer === LIMITS_LAYER) return limitNames(a.generic?.limits?.limitKeys ?? e.generic?.limits ?? []);
	if (layer === SDK_GUARD_LAYER) return guardFunctions(e, a);
	if (layer === "sdk") return e.protections.sdk.map((r) => r.id).join(", ");
	return e.protections.edge.map((p) => p.id).join(", ");
}

const when = (iso: string) => (iso ? formatDateTime(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`, { dateStyle: "medium", timeStyle: "short" }) : "—");

/** SHIELD: generic protection — a layer's generic state where it has no patch: the classes and what they do; Edge's is shown only. */
function GenericCell({ state, layer, asset, exposure, canAct, onAct }: { state: GenericLayerState; layer: "sdk" | "edge"; asset: ExposureAsset; exposure: Exposure; canAct: boolean; onAct: (p: Pending) => void }) {
	const m = getMessage();
	const names = layer === "sdk" ? sdkClassNames(state.sdkClasses) : edgeClassNames(state.edgeClasses);
	if (layer === "edge" || !state.available) {
		return (
			<div className="flex flex-col gap-1 text-xs" data-testid={`known-cve-generic-${layer}`}>
				<div className="flex flex-wrap items-center gap-1">
					<span className={`${BADGE} ${COVERAGE_TONE.generic}`}>{m.KCVE_GENERIC_LABEL}</span>
					{state.available ? <span className={`${BADGE} ${MODE_TONE[state.mode]}`}>{m.KCVE_MODE_LABEL[state.mode]}</span> : <span className={MUTED}>{m.KCVE_LAYER_UNAVAILABLE[state.reason ?? "unknown"]}</span>}
				</div>
				<span className={MUTED}>{names}</span>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-1" data-testid="known-cve-generic-sdk">
			<LayerCell state={state} layer={GENERIC_SDK_LAYER} asset={asset} exposure={exposure} canAct={canAct} onAct={onAct} canBlock={classesCanBlock(state.sdkClasses)} />
			<span className={`text-xs ${MUTED}`}>{names}</span>
		</div>
	);
}

function LayerCell({ state, layer, asset, exposure, canAct, onAct, canBlock = true }: { state: LayerState; layer: FlowLayer; asset: ExposureAsset; exposure: Exposure; canAct: boolean; onAct: (p: Pending) => void; canBlock?: boolean }) {
	const m = getMessage();
	// SHIELD: generic protection — no patch at this layer: the class this layer enforces, if any.
	const generic = layer === "edge" || layer === "sdk" ? asset.generic?.[layer] : undefined;
	if (!state.available && state.reason === "no_patch" && generic && generic.reason !== "no_class")
		return <GenericCell state={generic} layer={layer as "sdk" | "edge"} asset={asset} exposure={exposure} canAct={canAct} onAct={onAct} />;
	if (!state.available) return <span className={`text-xs ${MUTED}`}>{m.KCVE_LAYER_UNAVAILABLE[state.reason ?? "unknown"]}</span>;
	const act = (mode: LayerMode) => onAct({ advisory: exposure.advisory, asset: asset.name, layer, mode, what: whatOf(exposure, asset, layer) });
	const label = m.KCVE_LAYER_LABEL[layer];
	return (
		<div className="flex flex-col gap-1">
			<div className="flex flex-wrap items-center gap-1">
				<span className={`${BADGE} ${MODE_TONE[state.mode]}`}>{m.KCVE_MODE_LABEL[state.mode]}</span>
				{state.viaFlow ? <span className={`text-xs ${MUTED}`}>{m.KCVE_VIA_FLOW}</span> : null}
			</div>
			{canAct ? (
				<div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
					{state.mode === "off" ? (
						<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => act("monitor")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_MONITOR, label, exposure.advisory, asset.name)}>
							{m.KCVE_ACTION_MONITOR}
						</Button>
					) : null}
					{state.mode !== "block" && canBlock ? (
						<Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => act("block")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_BLOCK, label, exposure.advisory, asset.name)}>
							{m.KCVE_ACTION_BLOCK}
						</Button>
					) : null}
					{state.viaFlow ? (
						<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => act("off")} aria-label={m.KCVE_ACTION_ARIA(m.KCVE_ACTION_OFF, label, exposure.advisory, asset.name)}>
							{m.KCVE_ACTION_OFF}
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** SHIELD: generic protection — the row's one Protect: the best layer available now (protect-choice.ts). */
function ProtectCell({ asset, exposure, canAct, onAct }: { asset: ExposureAsset; exposure: Exposure; canAct: (layer: FlowLayer) => boolean; onAct: (p: Pending) => void }) {
	const m = getMessage();
	if (exposure.resolved || asset.status !== "affected") return null;
	const choice = protectChoice(exposure, asset, canAct);
	// SHIELD: virtual patching, OS layer — a host is never behind Edge, and an OS package with no Edge rule has containment.
	if (asset.os && (choice.kind === "none" || (asset.kind === "host" && choice.kind === "needs_agent")))
		return (
			<span className={`text-xs ${MUTED}`} data-testid="known-cve-os-protect">
				{asset.kind === "host" ? m.KCVE_OS_PROTECT_HOST : m.KCVE_OS_PROTECT_HINT}
			</span>
		);
	switch (choice.kind) {
		case "act": {
			// Without permission (or in a freeze) the row only says what could protect it.
			if (!choice.allowed) return <span className={`text-xs ${MUTED}`}>{m.KCVE_PROTECT_AVAILABLE(m.KCVE_LAYER_LABEL[choice.layer])}</span>;
			const action = choice.mode === "block" ? m.KCVE_PROTECT_BLOCK_ACTION : m.KCVE_PROTECT_ACTION;
			return (
				<div className="flex flex-col gap-1 text-xs" onClick={(ev) => ev.stopPropagation()}>
					<Button
						size="sm"
						className="h-7 px-2 text-xs"
						onClick={() => onAct({ advisory: exposure.advisory, asset: asset.name, layer: choice.layer, mode: choice.mode, what: whatOf(exposure, asset, choice.layer) })}
						aria-label={m.KCVE_PROTECT_ARIA(action, exposure.advisory, asset.name)}
					>
						{action}
					</Button>
					<span className={MUTED}>{m.KCVE_LAYER_LABEL[choice.layer]}</span>
				</div>
			);
		}
		case "protected":
			return <span className={`${BADGE} ${MODE_TONE[choice.mode]}`}>{m.KCVE_PROTECTED(choice.layer === "edge_class" ? m.KCVE_LAYER_LABEL.edge : m.KCVE_LAYER_LABEL[choice.layer], m.KCVE_MODE_LABEL[choice.mode])}</span>;
		case "edge_class_on":
			return <span className={`text-xs ${MUTED}`}>{m.KCVE_EDGE_GENERIC_ON(m.KCVE_MODE_LABEL[choice.mode], edgeClassNames(asset.generic?.edge.edgeClasses ?? []))}</span>;
		case "edge_class_off":
			return <span className={`text-xs ${MUTED}`}>{m.KCVE_EDGE_GENERIC_OFF(edgeClassNames(asset.generic?.edge.edgeClasses ?? []))}</span>;
		case "needs_agent":
			return <span className={`text-xs ${MUTED}`}>{m.KCVE_NEEDS_AGENT(choice.sdk, choice.edge, choice.via)}</span>;
		// SHIELD: nothing runs to protect; or what protects it could not be worked out (never "no protection" under a coverage badge that says otherwise).
		case "not_running":
			return (
				<span className={`text-xs ${MUTED}`} data-testid="known-cve-not-running">
					{m.KCVE_NOT_RUNNING_PROTECT}
				</span>
			);
		case "unavailable":
			return <span className={`text-xs ${MUTED}`}>{m.KCVE_PROTECT_UNAVAILABLE[choice.reason]}</span>;
		default:
			return <span className={`text-xs ${MUTED}`}>{m.KCVE_NOTHING_TO_PROTECT}</span>;
	}
}

/**
 * SHIELD: virtual patching, OS layer — an OS package asset's Edge cell: the Edge rule (a CVE signature from the
 * protection feed) on its workload's routes, protected exactly as an app's Edge pack is. A host has no Edge routes.
 */
export function OsEdgeRuleCell({ asset, exposure, canAct, onAct }: { asset: ExposureAsset; exposure: Exposure; canAct: boolean; onAct: (p: Pending) => void }) {
	const m = getMessage();
	const none = !asset.edge.available && asset.edge.reason === "no_patch";
	return (
		<div className="flex flex-col gap-1" data-testid="known-cve-os-edge-rule">
			<span className="text-xs font-medium" title={m.KCVE_OS_EDGE_RULE_HINT}>
				{m.KCVE_OS_EDGE_RULE}
			</span>
			{asset.kind === "host" ? (
				<span className={`text-xs ${MUTED}`}>{m.KCVE_OS_EDGE_RULE_HOST}</span>
			) : none ? (
				<span className={`text-xs ${MUTED}`}>{m.KCVE_OS_EDGE_RULE_NONE}</span>
			) : (
				<LayerCell state={asset.edge} layer="edge" asset={asset} exposure={exposure} canAct={canAct} onAct={onAct} />
			)}
		</div>
	);
}

/** SHIELD: code scan only — the one label a code-only asset's Edge and SDK cells carry. */
function CodeOnlyLabel() {
	const m = getMessage();
	return (
		<span className={`${BADGE} ${NEUTRAL}`} title={m.KCVE_CODE_ONLY_TITLE} data-testid="known-cve-code-only">
			{m.KCVE_CODE_ONLY_BADGE}
		</span>
	);
}

/** SHIELD: the CVE protection feed's setup: one notice at the top when it is not in force, saying what applies and how an admin turns it on. */
export function FeedNotice({ setup }: { setup?: FeedSetup }) {
	const m = getMessage();
	if (!setup || setup.state === "on") return null;
	const text = setup.state === "waiting" ? m.KCVE_FEED_WAITING(setup.pull) : setup.state === "invalid_key" ? m.KCVE_FEED_INVALID_KEY : m.KCVE_FEED_OFF(setup.builtIn.edgePacks, setup.builtIn.sdkRules);
	return (
		<div role="note" aria-label={m.KCVE_FEED_TITLE} className="flex flex-col gap-1 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200" data-testid="known-cves-feed-notice">
			<span className="font-medium">{m.KCVE_FEED_TITLE}</span>
			<span>{text}</span>
			{setup.state === "off" ? <span className="text-xs">{m.KCVE_FEED_HOW}</span> : null}
		</div>
	);
}

function DetailPanel({ advisory, generation }: { advisory: string; generation: number }) {
	const m = getMessage();
	const [load, setLoad] = useState<DetailLoad>({ state: "loading" });
	const seq = useRef(0);
	const fetchDetail = useCallback(async () => {
		const mine = ++seq.current;
		const settle = (next: DetailLoad) => {
			if (seq.current === mine) setLoad(next);
		};
		setLoad({ state: "loading" });
		try {
			const response = await fetch(`${KNOWN_CVES_API}?${new URLSearchParams({ advisory }).toString()}`, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => ({}))) as { data?: ExposureDetail };
			if (!response.ok || !body.data) return settle({ state: "error" });
			settle({ state: "ready", data: body.data });
		} catch {
			settle({ state: "error" });
		}
	}, [advisory]);
	useEffect(() => {
		void fetchDetail();
	}, [fetchDetail, generation]);

	if (load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "error") {
		return (
			<div className="flex items-center gap-3 p-3 text-sm text-red-700 dark:text-red-300">
				{m.KCVE_DETAIL_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchDetail()}>
					{m.KCVE_RETRY}
				</Button>
			</div>
		);
	}
	const { exposure: e, hits } = load.data;
	return (
		<div className="flex flex-col gap-3 p-3 text-xs" data-testid="known-cve-detail">
			<div>
				<div className="text-sm font-medium">{e.title}</div>
				<div className={MUTED}>{e.advisory}</div>
				{/* SHIELD: CVE impact reports — this advisory's report, generated here. */}
				<div className="mt-2">
					<GenerateCveReportButton advisory={e.advisory} />
				</div>
			</div>
			{e.aliases.length ? (
				<div>
					<div className="font-medium">{m.KCVE_DETAIL_ALIASES}</div>
					{/* SHIELD: inline enrichment links — each CVE and GHSA alias at OSV.dev, CISA KEV, GitHub. */}
					<ul className={`flex flex-col gap-0.5 font-mono ${MUTED}`}>
						{e.aliases.map((alias) => (
							<li key={alias} className="flex flex-wrap items-center gap-2">
								{alias}
								<IndicatorLinks value={alias} kinds={["cve", "ghsa"]} className="font-sans" />
							</li>
						))}
					</ul>
				</div>
			) : null}
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_SOURCE}</div>
				<ul className="mt-1 flex flex-col gap-0.5">
					{e.origins.map((o) => (
						<li key={o}>
							{m.KCVE_ORIGIN_LABEL[o]}
							{o === "osv" && e.osv.length ? <span className={MUTED}> · {e.osv.map((r) => m.KCVE_OSV_RECORD(r.id, m.KCVE_OSV_DATABASE[r.source] ?? m.KCVE_OSV_DATABASE.osv)).join(", ")}</span> : null}
						</li>
					))}
				</ul>
				{e.origins.includes("osv") ? <div className={`mt-1 ${MUTED}`}>{m.KCVE_ATTRIBUTION}</div> : null}
			</div>
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_EXPLOITATION}</div>
				<div>{e.kev ? m.KCVE_KEV_LISTED(e.kev.dateAdded) : <span className={MUTED}>{m.KCVE_NO_KEV}</span>}</div>
				<div>{e.epss ? m.KCVE_EPSS_DETAIL(e.epss.score, e.epss.percentile) : <span className={MUTED}>{m.KCVE_NO_EPSS}</span>}</div>
				{/* SHIELD: virtual patching — Metasploit exploit module, attributed */}
				{e.metasploit ? (
					<div>
						<div>{m.KCVE_MSF_DETAIL(e.metasploit.modules, e.metasploit.bestRank, e.metasploit.noLogin, e.metasploit.latest)}</div>
						{e.metasploit.names.length ? <div className={`font-mono ${MUTED}`}>{m.KCVE_MSF_MODULES(e.metasploit.names.join(", "))}</div> : null}
						<div className={MUTED}>{m.KCVE_MSF_SOURCE}</div>
					</div>
				) : (
					<div className={MUTED}>{m.KCVE_NO_MSF}</div>
				)}
				{e.cvss !== null ? <div>{m.KCVE_CVSS(e.cvss)}</div> : null}
			</div>
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_RANGES}</div>
				<div className={MUTED}>{m.KCVE_DETAIL_PACKAGES(osEcosystemLabel(e.ecosystem) ?? e.ecosystem, e.packages.join(", "))}</div>
				<ul className="mt-1 list-inside list-disc">
					{e.ranges.map(([from, to]) => (
						<li key={`${from}-${to}`} className="font-mono">
							{m.KCVE_RANGE(from, to)}
						</li>
					))}
				</ul>
			</div>
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_ASSETS}</div>
				<ul className="mt-1 flex flex-col gap-0.5">
					{e.assets.map((a) => (
						<li key={`${a.name}-${a.package}`}>
							<span className="font-medium">{a.name}</span> <span className="font-mono">{m.KCVE_VERSION_TO_FIXED(a.package, a.version, a.fixed)}</span>{" "}
							<span className={MUTED}>
								{m.KCVE_ASSET_STATUS[a.status]} · {m.KCVE_SEEN(when(a.firstSeen), when(a.lastSeen))}
								{a.sources?.length ? ` · ${m.KCVE_SOURCES(a.sources.map((s) => m.KCVE_SOURCE_LABEL[s]))}` : null}
								{/* SHIELD: only a code scan found it, and no running app has this name. */}
								{isCodeOnly(a) ? ` · ${m.KCVE_CODE_ONLY_BADGE}` : null}
							</span>
						</li>
					))}
				</ul>
			</div>
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_EDGE}</div>
				{e.protections.edge.length ? (
					<ul className="mt-1 flex flex-col gap-1">
						{e.protections.edge.map((p) => (
							<li key={p.id}>
								<span className="font-mono">{p.id}</span>
								{p.title ? <span className={MUTED}> · {p.title}</span> : null}
								<ul className="ml-4 list-inside list-disc">
									{p.ruleIds.map((id, i) => (
										<li key={id}>
											<span className="font-mono">{id}</span> {p.messages[i] ? <span className={MUTED}>{p.messages[i]}</span> : null}{" "}
											{hits.edge ? <span>{m.KCVE_EDGE_HITS(hits.edge[String(id)] ?? 0, hits.edgeHours)}</span> : <span className={MUTED}>{m.KCVE_HITS_UNAVAILABLE}</span>}
										</li>
									))}
								</ul>
							</li>
						))}
					</ul>
				) : (
					<div className={MUTED}>{m.KCVE_NO_EDGE_PATCH}</div>
				)}
			</div>
			<div>
				<div className="font-medium">{m.KCVE_DETAIL_SDK}</div>
				{e.protections.sdk.length ? (
					<ul className="mt-1 flex flex-col gap-1">
						{e.protections.sdk.map((r) => {
							const rows = (hits.rasp ?? []).filter((h) => h.rule === r.id);
							return (
								<li key={r.id}>
									<span className="font-mono">{r.id}</span> <span className={MUTED}>· {r.title}</span>
									<ul className="ml-4 list-inside list-disc">
										{r.matches.map((x) => (
											<li key={x} className="font-mono">
												{x}
											</li>
										))}
									</ul>
									<div className="ml-4">
										{hits.rasp === null ? (
											<span className={MUTED}>{m.KCVE_HITS_UNAVAILABLE}</span>
										) : rows.length ? (
											rows.map((h) => <div key={`${h.app}-${h.decision}`}>{m.KCVE_SDK_HIT(h.app, h.decision, h.events, when(h.lastSeen))}</div>)
										) : (
											<span className={MUTED}>{m.KCVE_NO_HITS(hits.raspDays)}</span>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				) : (
					<div className={MUTED}>{m.KCVE_NO_SDK_PATCH}</div>
				)}
			</div>
			{/* SHIELD: generic protection — the weaknesses and the classes they map to. */}
			<div data-testid="known-cve-detail-generic">
				<div className="font-medium">{m.KCVE_DETAIL_GENERIC}</div>
				{e.cwe?.length ? <div className={MUTED}>{m.KCVE_DETAIL_CWE(e.cwe.join(", "))}</div> : <div className={MUTED}>{m.KCVE_NO_CWE}</div>}
				{e.generic?.sdk.length ? <div>{m.KCVE_GENERIC_SDK(sdkClassNames(e.generic.sdk))}</div> : null}
				{e.generic?.sdk.includes("xss") ? <div className={MUTED}>{m.KCVE_XSS_MONITOR_ONLY}</div> : null}
				{e.generic?.edge.length ? <div>{m.KCVE_GENERIC_EDGE(edgeClassNames(e.generic.edge))}</div> : null}
				{e.generic?.limits?.length ? <div>{m.KCVE_GENERIC_LIMITS(limitNames(e.generic.limits))}</div> : null}
				{e.cwe?.length && !e.generic?.sdk.length && !e.generic?.edge.length && !e.generic?.limits?.length ? <div className={MUTED}>{m.KCVE_NO_GENERIC}</div> : null}
			</div>
			{e.references.length ? (
				<div>
					<div className="font-medium">{m.KCVE_DETAIL_REFERENCES}</div>
					<ul className="mt-1 flex flex-col gap-0.5">
						{e.references.map((href) => (
							<li key={href} className="break-all">
								<a href={href} target="_blank" rel="noopener noreferrer" className="text-sky-700 underline dark:text-sky-400">
									{href}
								</a>
							</li>
						))}
					</ul>
				</div>
			) : null}
		</div>
	);
}

/**
 * SHIELD: security consolidation — the Vulnerabilities screen's tabs: an app's
 * packages (dependencies) or the OS packages of hosts and workloads. Absent:
 * every asset, as the page was.
 */
export type KnownCvesScope = "dependencies" | "os";
const inScope = (scope: KnownCvesScope, kind: ExposureAsset["kind"]) => (scope === "dependencies" ? kind === "app" : kind !== "app");

/** The exposures with only the assets in scope (an exposure with none left drops out), and their coverage summary (counted again when `recount`: SHIELD: the list was narrowed before). */
export function scopeExposures(data: Pick<KnownCvesData, "exposures" | "coverage">, scope?: KnownCvesScope, recount = false): Pick<KnownCvesData, "exposures" | "coverage"> {
	if (!scope && !recount) return data;
	const exposures = !scope
		? data.exposures
		: data.exposures.flatMap((e) => {
				const assets = e.assets.filter((a) => inScope(scope, a.kind));
				return assets.length ? [{ ...e, assets }] : [];
			});
	const coverage = { patched: 0, guarded: 0, generic: 0, upgrade: 0, total: 0 };
	for (const e of exposures) {
		if (e.resolved) continue;
		coverage[e.coverage] += 1;
		coverage.total += 1;
	}
	return { exposures, coverage };
}

export default function KnownCves({ scope }: { scope?: KnownCvesScope } = {}) {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const configId = useRootStore(getDatabaseConfigList)?.find((c) => c.isCurrent)?.id ?? "";
	const generation = useRef(0);
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [selected, setSelected] = useState("");
	const [pending, setPending] = useState<Pending | null>(null);
	const [comment, setComment] = useState("");
	const [saving, setSaving] = useState(false);
	const [notice, setNotice] = useState<{ tone: "error" | "info"; text: string } | null>(null);
	const [showResolved, setShowResolved] = useState(false);
	const [kevOnly, setKevOnly] = useState(false);
	const [coverageFilter, setCoverageFilter] = useState<Coverage | "all">("all");
	const [severityFilter, setSeverityFilter] = useState("all");
	const [detailGeneration, setDetailGeneration] = useState(0);
	// SHIELD: Known CVEs by fix — the list by CVE (as it was) or grouped by the upgrade that clears it.
	const [view, setView] = useState<"cve" | "fix">("cve");
	// SHIELD: faceted list sidebar — the facets with no control of their own (status narrows "show resolved").
	const [statusFacet, setStatusFacet] = useState<"resolved" | undefined>(undefined);
	const [appFacet, setAppFacet] = useState<string | undefined>(undefined);
	const [seenFacet, setSeenFacet] = useState<string | undefined>(undefined);
	// SHIELD: code-scan targets no running app matches are hidden until asked for.
	const [showCodeOnly, setShowCodeOnly] = useState(false);

	const fetchData = useCallback(async () => {
		const mine = ++generation.current;
		const settle = (next: Load) => {
			if (generation.current === mine) setLoad(next);
		};
		setLoad({ state: "loading" });
		try {
			const response = await fetch(KNOWN_CVES_API, { headers: getRequestHeaders({}) });
			if (response.status === 401 || response.status === 403) return settle({ state: "forbidden" });
			if (!response.ok) return settle({ state: "error" });
			const body = (await response.json()) as { data?: KnownCvesData };
			if (!body.data) return settle({ state: "error" });
			settle({ state: "ready", data: body.data });
		} catch {
			settle({ state: "error" });
		}
	}, []);

	useEffect(() => {
		if (pingStatus === "pending") {
			generation.current++;
			setLoad({ state: "loading" });
			return;
		}
		setSelected("");
		setPending(null);
		void fetchData();
	}, [fetchData, pingStatus, configId]);

	const confirm = async () => {
		if (!pending) return;
		setSaving(true);
		setNotice(null);
		try {
			const response = await fetch(`${KNOWN_CVES_API}/protect`, {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({ advisory: pending.advisory, asset: pending.asset, layer: pending.layer, mode: pending.mode, ...(pending.mode === "block" ? { confirmBlock: true } : {}), ...(comment.trim() ? { changeComment: comment.trim() } : {}) }),
			});
			const body = (await response.json().catch(() => ({}))) as { data?: { changed: boolean; mode: LayerMode }; err?: string };
			if (response.status === 202) setNotice({ tone: "info", text: m.KCVE_SUBMITTED_FOR_APPROVAL });
			else if (!response.ok || !body.data) {
				setNotice({ tone: "error", text: body.err || m.KCVE_PROTECT_FAILED });
				return;
			} else if (!body.data.changed) setNotice({ tone: "info", text: m.KCVE_ALREADY(m.KCVE_MODE_LABEL[body.data.mode]) });
			else if (pending.mode !== "off" && body.data.mode !== pending.mode) setNotice({ tone: "info", text: m.KCVE_MODE_DIFFERS(m.KCVE_MODE_LABEL[body.data.mode]) });
			setPending(null);
			setComment("");
			setDetailGeneration((g) => g + 1);
			void fetchData();
		} catch {
			setNotice({ tone: "error", text: m.KCVE_PROTECT_FAILED });
		} finally {
			setSaving(false);
		}
	};

	if (pingStatus === "pending" || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.KCVE_FORBIDDEN}</p>;
	if (load.state === "error") {
		return (
			<div className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{m.KCVE_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={() => void fetchData()}>
					{m.KCVE_RETRY}
				</Button>
			</div>
		);
	}

	const { unavailable, canManage, canManageEdge, freeze, commentMode, window, import: importState } = load.data;
	// SHIELD: code-only assets (a code scan's target no running app matches) leave the list, tiles and summary unless shown.
	const split = splitCodeOnly(load.data.exposures);
	const codeOnlyApps = Array.from(new Set(split.codeOnly.map((c) => c.asset.name))).sort();
	const hideCodeOnly = !showCodeOnly && split.codeOnly.length > 0;
	const { exposures, coverage } = scopeExposures({ exposures: hideCodeOnly ? split.running : load.data.exposures, coverage: load.data.coverage }, scope, hideCodeOnly);
	const codeOnlyRows = split.codeOnly.filter((c) => !scope || inScope(scope, c.asset.kind)).length;
	const frozen = freeze.stopsYou;
	const open = exposures.filter((e) => !e.resolved);
	// SHIELD: faceted list sidebar — every filter is a facet selection over the exposures read once (lib/ui/facets.ts).
	const facetDefs = exposureFacets(new Date());
	const selection: Partial<Record<ExposureFacetKey, string>> = {
		status: showResolved ? statusFacet : "open",
		severity: severityFilter === "all" ? undefined : severityFilter,
		coverage: coverageFilter === "all" ? undefined : coverageFilter,
		kev: kevOnly ? KEV_VALUE : undefined,
		app: appFacet,
		seen: seenFacet,
	};
	const filtering = kevOnly || coverageFilter !== "all" || severityFilter !== "all" || !!appFacet || !!seenFacet;
	const shown = filterByFacets(exposures, facetDefs, selection);
	const clearFilters = () => {
		setKevOnly(false);
		setCoverageFilter("all");
		setSeverityFilter("all");
		setAppFacet(undefined);
		setSeenFacet(undefined);
	};
	const applySelection = (next: Partial<Record<string, string | undefined>>) => {
		setShowResolved(next.status !== "open");
		setStatusFacet(next.status === "resolved" ? "resolved" : undefined);
		setSeverityFilter(next.severity ?? "all");
		setCoverageFilter((next.coverage as Coverage | undefined) ?? "all");
		setKevOnly(next.kev === KEV_VALUE);
		setAppFacet(next.app);
		setSeenFacet(next.seen);
	};
	const counts = facetCounts(exposures, facetDefs, selection);
	const facetLabel: Record<ExposureFacetKey, (v: string) => string> = {
		status: (v) => m.KCVE_FACET_STATUS_LABEL[v] ?? v,
		severity: (v) => m.KCVE_SEVERITY_LABEL[v] ?? v,
		coverage: (v) => m.KCVE_COVERAGE_LABEL[v as Coverage] ?? v,
		kev: () => m.KCVE_KEV_BADGE,
		app: (v) => v,
		seen: (v) => (v === RECENT_VALUE ? m.FACETS_LAST_24H : v),
	};
	const facetGroups: FacetSidebarGroup[] = (["status", "severity", "coverage", "kev", "app", "seen"] as const).map((key) => ({
		key,
		label: m.KCVE_FACET_LABEL[key],
		total: counts[key].total,
		selected: selection[key],
		values: counts[key].values.map((v) => ({ value: v.value, label: facetLabel[key](v.value), count: v.count })),
	}));
	const openCve = (advisory: string) => {
		setView("cve");
		setSelected(advisory);
	};
	// SHIELD: generic protection — a class on in the SDK, or Edge's WAF covering it, counts as protection too;
	// virtual patching, OS layer — so does runtime containment.
	const protectedCount = open.filter((e) =>
		e.assets.some(
			(a) =>
				a.edge.mode !== "off" ||
				a.sdk.mode !== "off" ||
				(a.generic?.sdk.available && a.generic.sdk.mode !== "off") ||
				(a.generic?.edge.available && a.generic.edge.mode !== "off") ||
				(a.generic?.limits?.available && a.generic.limits.mode !== "off") ||
				// SHIELD: CVE function guards.
				(a.guard?.available && a.guard.mode !== "off") ||
				(a.os?.containment.mode ?? "off") !== "off"
		)
	).length;
	// SHIELD: per-route request limits are Edge settings too.
	const canActOn = (layer: FlowLayer) => canManage && !frozen && ((layer !== "edge" && layer !== LIMITS_LAYER) || canManageEdge);
	const pendingLabel = pending ? m.KCVE_PENDING(m.KCVE_ACTION_LABEL[pending.mode], m.KCVE_LAYER_LABEL[pending.layer], pending.advisory, pending.asset) : "";

	return (
		<div className="flex flex-col gap-4">
			{/* SHIELD: the CVE protection feed is not in force: say what applies and how an admin turns it on. */}
			<FeedNotice setup={load.data.feedSetup} />
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Tile label={m.KCVE_TILE_OPEN} value={open.length} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.KCVE_TILE_APPS} value={new Set(open.flatMap((e) => e.assets.filter((a) => a.status === "affected").map((a) => a.name))).size} />
				<Tile label={m.KCVE_TILE_PROTECTED} value={protectedCount} tone="text-emerald-600 dark:text-emerald-400" />
				<Tile label={m.KCVE_TILE_RESOLVED} value={exposures.length - open.length} onClick={() => setShowResolved((v) => !v)} pressed={showResolved} />
			</div>

			<div role="status" aria-label={m.KCVE_COVERAGE_SUMMARY_LABEL} className="flex flex-wrap items-center gap-2 text-sm" data-testid="known-cves-coverage">
				<span className="font-medium">{m.KCVE_COVERAGE_SUMMARY_LABEL}:</span>
				<span>{m.KCVE_COVERAGE_SUMMARY(coverage.patched, coverage.generic ?? 0, coverage.upgrade, coverage.total, coverage.guarded ?? 0)}</span>
				{/* SHIELD: CVE function guards — what each coverage state means. */}
				<span className={`w-full text-xs ${MUTED}`} data-testid="known-cves-coverage-legend">
					{m.KCVE_COVERAGE_LEGEND}
				</span>
				{/* SHIELD: virtual patching, OS layer — the layers that protect an OS package, each named apart. */}
				{scope === "os" || (!scope && exposures.some((e) => e.assets.some((a) => !!a.os))) ? (
					<span className={`w-full text-xs ${MUTED}`} data-testid="known-cves-os-legend">
						{m.KCVE_OS_LAYERS_LEGEND}
					</span>
				) : null}
				{/* SHIELD: CVE impact reports — every open CVE, generated here. */}
				{open.length ? <GenerateCveReportButton /> : null}
			</div>

			{load.data.auto ? <AutoProtect auto={load.data.auto} canChange={canManage && !frozen} commentMode={commentMode} onChanged={() => void fetchData()} /> : null}
			{load.data.promote ? <AutoPromote promote={load.data.promote} canChange={canManage && !frozen} commentMode={commentMode} onChanged={() => void fetchData()} /> : null}

			<p className={`text-xs ${MUTED}`} data-testid="known-cves-import">
				{!importState.last
					? importState.enabled
						? m.KCVE_IMPORT_NOT_RUN
						: m.KCVE_IMPORT_OFF
					: [m.KCVE_IMPORT_LAST(when(importState.last.finishedAt ?? importState.last.startedAt), importState.last.held), importState.last.status === "partial" ? m.KCVE_IMPORT_PARTIAL : importState.last.status === "failed" ? m.KCVE_IMPORT_FAILED : ""]
							.filter(Boolean)
							.join(" ")}
			</p>

			{/* SHIELD: code-scan targets no running app matches: hidden by default, said so, and shown on request (marked in every cell). */}
			{codeOnlyRows ? (
				<div role="status" className={`flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 p-3 text-xs dark:border-stone-800 ${MUTED}`} data-testid="known-cves-code-only">
					<span>{showCodeOnly ? m.KCVE_CODE_ONLY_SHOWN(codeOnlyRows) : m.KCVE_CODE_ONLY_HIDDEN(codeOnlyRows, codeOnlyApps)}</span>
					<Button size="sm" variant="outline" className="h-7 px-2 text-xs" aria-pressed={showCodeOnly} onClick={() => setShowCodeOnly((v) => !v)}>
						{showCodeOnly ? m.KCVE_CODE_ONLY_HIDE : m.KCVE_CODE_ONLY_SHOW}
					</Button>
				</div>
			) : null}

			<div className="flex flex-wrap items-center gap-3 text-xs">
				{/* SHIELD: Known CVEs by fix — by CVE or by the upgrade that clears it. */}
				<div role="group" aria-label={m.KCVE_VIEW_LABEL} className="inline-flex rounded-sm border border-stone-200 dark:border-stone-700">
					{(["cve", "fix"] as const).map((v) => (
						<button
							key={v}
							type="button"
							aria-pressed={view === v}
							onClick={() => setView(v)}
							className={`px-3 py-1 text-xs font-medium first:rounded-l last:rounded-r ${view === v ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
						>
							{m.KCVE_VIEW_LABELS[v]}
						</button>
					))}
				</div>
				<label className="flex items-center gap-1">
					<input type="checkbox" checked={kevOnly} onChange={(ev) => setKevOnly(ev.target.checked)} />
					{m.KCVE_FILTER_KEV}
				</label>
				<label className="flex items-center gap-1">
					{m.KCVE_FILTER_COVERAGE}
					<select className={SELECT} value={coverageFilter} onChange={(ev) => setCoverageFilter(ev.target.value as Coverage | "all")}>
						<option value="all">{m.KCVE_FILTER_ALL}</option>
						{COVERAGE_STATES.map((c) => (
							<option key={c} value={c}>
								{m.KCVE_COVERAGE_LABEL[c]}
							</option>
						))}
					</select>
				</label>
				<label className="flex items-center gap-1">
					{m.KCVE_FILTER_SEVERITY}
					<select className={SELECT} value={severityFilter} onChange={(ev) => setSeverityFilter(ev.target.value)}>
						<option value="all">{m.KCVE_FILTER_ALL}</option>
						{SEVERITY_FILTERS.map((sv) => (
							<option key={sv} value={sv}>
								{m.KCVE_SEVERITY_LABEL[sv]}
							</option>
						))}
					</select>
				</label>
				{filtering ? (
					<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={clearFilters}>
						{m.KCVE_CLEAR_FILTERS}
					</Button>
				) : null}
			</div>

			<div className="flex flex-wrap items-center gap-2 text-xs">
				<span className={MUTED}>{m.KCVE_WINDOW(window.days)}</span>
				{canManage ? null : <span className={MUTED}>{m.KCVE_READ_ONLY}</span>}
				{canManage && !canManageEdge ? <span className={MUTED}>{m.KCVE_EDGE_READ_ONLY}</span> : null}
			</div>

			{frozen ? (
				<p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300">
					{freeze.reason ? m.KCVE_FROZEN_WITH_REASON(freeze.reason) : m.KCVE_FROZEN}
				</p>
			) : null}
			{unavailable.length ? (
				<p role="status" className={`rounded-lg border border-stone-200 p-3 text-xs dark:border-stone-800 ${MUTED}`}>
					{m.KCVE_UNAVAILABLE(unavailable.map((u) => m.KCVE_PART_LABEL[u]).join(", "))}
				</p>
			) : null}
			{notice ? (
				<p
					role={notice.tone === "error" ? "alert" : "status"}
					className={
						notice.tone === "error"
							? "rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
							: "rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300"
					}
				>
					{notice.text}
				</p>
			) : null}

			{pending ? (
				<div role="dialog" aria-label={pendingLabel} className="flex flex-col gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900">
					<div className="font-medium">{pendingLabel}</div>
					{/* SHIELD: generic protection — what this turns on, before it is confirmed. */}
					{pending.mode !== "off" && pending.what ? <div data-testid="known-cve-protect-will">{m.KCVE_PROTECT_WILL[pending.layer](m.KCVE_MODE_LABEL[pending.mode], pending.what)}</div> : null}
					<div className={`text-xs ${MUTED}`}>{pending.mode === "block" ? m.KCVE_BLOCK_WARNING[pending.layer] : pending.mode === "off" ? m.KCVE_OFF_HINT : m.KCVE_MONITOR_HINT[pending.layer]}</div>
					{commentMode === "off" ? null : (
						<label className="flex flex-col gap-1 text-xs">
							<span>{commentMode === "required" ? m.KCVE_COMMENT_REQUIRED : m.KCVE_COMMENT_OPTIONAL}</span>
							<textarea className="min-h-12 rounded-md border border-stone-300 bg-white p-2 text-sm dark:border-stone-700 dark:bg-stone-950" value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
						</label>
					)}
					<div className="flex gap-2">
						<Button size="sm" disabled={saving || (commentMode === "required" && !comment.trim())} onClick={() => void confirm()}>
							{pending.mode === "block" ? m.KCVE_CONFIRM_BLOCK : m.KCVE_CONFIRM}
						</Button>
						<Button size="sm" variant="outline" disabled={saving} onClick={() => setPending(null)}>
							{m.KCVE_CANCEL}
						</Button>
					</div>
				</div>
			) : null}

			{/* SHIELD: faceted list sidebar — counts per facet beside the list; a click filters it. */}
			<div className="flex flex-col gap-4 lg:flex-row lg:items-start">
				<FacetSidebar
					label={m.FACETS_TITLE}
					groups={facetGroups}
					onToggle={(key, value) => applySelection(toggleFacet(selection, key, value))}
					onClear={(key) => applySelection({ ...selection, [key]: undefined })}
					onClearAll={() => applySelection({ status: "open" })}
				/>
				<div className="min-w-0 flex-1">
					{shown.length === 0 ? (
						<div className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
							<p className="font-medium">
								{unavailable.includes("components") ? m.KCVE_EMPTY_UNAVAILABLE : filtering && (showResolved ? exposures : open).length ? m.KCVE_FILTERED_EMPTY : exposures.length ? m.KCVE_EMPTY_ALL_RESOLVED : m.KCVE_EMPTY}
							</p>
							{filtering ? (
								<Button size="sm" variant="outline" className="mt-2" onClick={clearFilters}>
									{m.KCVE_CLEAR_FILTERS}
								</Button>
							) : (
								<p className="mt-1 text-xs">{m.KCVE_EMPTY_HINT}</p>
							)}
						</div>
					) : view === "fix" ? (
						<KnownCvesByFix exposures={shown} verifications={load.data.verification?.verifications} onOpenCve={openCve} />
					) : (
						<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
							<table className="w-full text-left text-sm">
								<thead className={`text-xs ${MUTED}`}>
									<tr className="border-b border-stone-200 dark:border-stone-800">
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_CVE}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_SEVERITY}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_COVERAGE}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_AFFECTED}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_EDGE}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_SDK}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_PROTECT}</th>
										<th className="px-3 py-2 font-medium">{m.KCVE_COL_STATE}</th>
									</tr>
								</thead>
								<tbody className="text-stone-800 dark:text-stone-200">
									{shown.map((e) =>
										e.assets.map((a, i) => (
											<Fragment key={`${e.advisory}-${a.name}-${a.package}`}>
												<tr
													className="cursor-pointer border-b border-stone-100 align-top hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
													onClick={() => setSelected(selected === e.advisory ? "" : e.advisory)}
													aria-expanded={selected === e.advisory}
												>
													<td className="px-3 py-2 text-xs">
														{i === 0 ? (
															<>
																<div className="flex flex-wrap items-center gap-1.5">
																	<span className="font-mono font-medium">{e.advisory}</span>
																	<IndicatorLinks value={e.advisory} kinds={["cve", "ghsa"]} />
																</div>
																<div className={`max-w-72 ${MUTED}`}>{e.title}</div>
																<Signals e={e} />
															</>
														) : null}
													</td>
													<td className="px-3 py-2 text-xs">{i === 0 ? <span className={`${BADGE} ${SEVERITY_TONE[e.severity] ?? NEUTRAL}`}>{m.KCVE_SEVERITY_LABEL[e.severity] ?? e.severity}</span> : null}</td>
													<td className="px-3 py-2 text-xs">
														{i === 0 ? <CoverageCell e={e} /> : null}
														{/* SHIELD: virtual patching — draft a patch where only the upgrade helps (patch-draft.tsx). */}
														{i === 0 ? <PatchDraftButton exposure={e} canManage={canManage} canManageEdge={canManageEdge} frozen={frozen} onChanged={() => void fetchData()} /> : null}
													</td>
													<td className="px-3 py-2 text-xs">
														<div className="font-medium">{a.name}</div>
														{/* SHIELD: only a code scan found it, and no running app has this name. */}
														{isCodeOnly(a) ? <CodeOnlyLabel /> : null}
														<div className="font-mono">{m.KCVE_VERSION_TO_FIXED(a.package, a.version, a.fixed)}</div>
														{/* SHIELD: OS package inventory — an OS package, fixed by updating the host's or image's packages. */}
														{osEcosystemLabel(a.ecosystem) ? <div className={MUTED}>{m.KCVE_OS_PACKAGE(osEcosystemLabel(a.ecosystem)!)}</div> : null}
														{a.os ? <OsLayerCell exposure={e} asset={a} canAct={canManage && !frozen && !e.resolved} commentMode={commentMode} onChanged={() => void fetchData()} /> : null}
														<div className={MUTED}>{m.KCVE_SEEN(when(a.firstSeen), when(a.lastSeen))}</div>
														{a.sources?.length ? <div className={MUTED}>{m.KCVE_SOURCES(a.sources.map((s) => m.KCVE_SOURCE_LABEL[s]))}</div> : null}
													</td>
													<td className="px-3 py-2">
														{/* SHIELD: a code-only asset: one label, never "Not behind Edge". */}
														{isCodeOnly(a) ? (
														<CodeOnlyLabel />
													) : a.os ? (
														// SHIELD: virtual patching, OS layer — the Edge rule for an OS package's workload.
														<OsEdgeRuleCell asset={a} exposure={e} canAct={canActOn("edge") && !e.resolved} onAct={setPending} />
													) : (
														<LayerCell state={a.edge} layer="edge" asset={a} exposure={e} canAct={canActOn("edge") && !e.resolved} onAct={setPending} />
													)}
														{/* SHIELD: per-route request limits — a denial-of-service class at Edge. */}
														{a.generic?.limits && !isCodeOnly(a) ? (
															<div className="mt-2 flex flex-col gap-1" data-testid="known-cve-limits">
																<span className={`text-xs ${MUTED}`}>{m.KCVE_GENERIC_LIMITS(limitNames(a.generic.limits.limitKeys ?? e.generic?.limits ?? []))}</span>
																<LayerCell state={a.generic.limits} layer={LIMITS_LAYER} asset={a} exposure={e} canAct={canActOn(LIMITS_LAYER) && !e.resolved} onAct={setPending} />
															</div>
														) : null}
													</td>
													<td className="px-3 py-2">
														{/* SHIELD: a code-only asset: one label, never "SDK not installed". */}
														{isCodeOnly(a) ? (
															<CodeOnlyLabel />
														) : a.os ? (
															// SHIELD: virtual patching, OS layer — no SDK runs inside an OS package.
															<span className={`text-xs ${MUTED}`}>{m.KCVE_OS_SDK_NOT_APPLICABLE}</span>
														) : (
															<>
																<LayerCell state={a.sdk} layer="sdk" asset={a} exposure={e} canAct={canActOn("sdk") && !e.resolved} onAct={setPending} />
																{/* SHIELD: CVE function guards. */}
																<GuardCell exposure={e} asset={a} canAct={canActOn(SDK_GUARD_LAYER) && !e.resolved && a.status === "affected"} onAct={setPending} />
															</>
														)}
													</td>
													<td className="px-3 py-2">
														<ProtectCell asset={a} exposure={e} canAct={canActOn} onAct={setPending} />
														{/* SHIELD: virtual patching — effectiveness (attempts.tsx). */}
														<AttemptsCell attempts={load.data.attempts} exposure={e} asset={a} />
														{/* SHIELD: virtual patching — verification (verify.tsx). */}
														<VerifyCell
															data={load.data.verification}
															exposure={e}
															asset={a}
															allOnApp={protectionsOnApp(shown, a.name)}
															promoteOn={(load.data.promote?.mode ?? "off") !== "off"}
															onChanged={() => void fetchData()}
														/>
													</td>
													<td className="px-3 py-2 text-xs">
														<span className={`${BADGE} ${a.status === "affected" ? (SEVERITY_TONE.high ?? NEUTRAL) : MODE_TONE.block}`}>{m.KCVE_ASSET_STATUS[a.status]}</span>
														{a.reportedFixed ? <div className={MUTED}>{m.KCVE_REPORTED_FIXED(a.reportedFixed)}</div> : null}
													</td>
												</tr>
												{selected === e.advisory && i === e.assets.length - 1 ? (
													<tr className="border-b border-stone-100 dark:border-stone-800/60">
														<td colSpan={8} className="bg-stone-50 dark:bg-stone-950/40">
															<DetailPanel advisory={e.advisory} generation={detailGeneration} />
														</td>
													</tr>
												) : null}
											</Fragment>
										))
									)}
								</tbody>
							</table>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
