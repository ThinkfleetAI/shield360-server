"use client";

/**
 * SHIELD: All detections — the first tab of Security → Detections: every
 * source in one list, open work first. A row opens a side panel with the
 * details, a quick action where the source has one, and "Open a case" to
 * hand it to someone. Presentation only: each source's own route decides
 * what this person may see and change.
 */

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { RefreshCw, Sparkles } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { Empty, Loading, MUTED, SeverityBadge, when } from "@/components/(playground)/command/command-parts";
import BehaviorEvents from "@/components/(playground)/detections/behavior-events";
import EdgeBlockButton from "@/components/(playground)/detections/edge-block-button";
import EdgeRuleActions, { AttackBlockButton } from "@/components/(playground)/detections/edge-rule-actions";
import FeatureAccess from "@/components/rbac/feature-access";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import {
	DETECTION_SOURCES,
	DETECTION_STATUS_VIEWS,
	detectionMatch,
	detectionsForApp,
	filterDetections,
	sortDetections,
	statusCounts,
	type Detection,
	type DetectionResponse,
	type DetectionSource,
	type DetectionStatusView,
} from "@/lib/detections/unified";
import { cn } from "@/lib/utils";
// SHIELD: app identity and the address's period — an app's records under every name it goes by; a custom range kept.
import type { AppAliases } from "@/lib/security/app-aliases";
import { detectionPeriodFromQuery, isDetectionRange, type DetectionRange } from "@/lib/detections/period";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { DETECTION_WINDOWS, openCaseFor, runDetectionAction, useDetections, type DetectionWindow, type SourceState } from "./use-detections";
// SHIELD: faceted list sidebar and indicator enrichment links.
import FacetSidebar, { type FacetSidebarGroup } from "@/components/common/facet-sidebar";
import IndicatorLinks from "@/components/common/indicator-links";
import { FACT_INDICATOR_KINDS } from "@/lib/security/indicator-links";
import { detectionFacetView, type DetectionFacetKey } from "@/lib/detections/facets";
import { RECENT_VALUE, toggleFacet } from "@/lib/ui/facets";
// SHIELD: AI analyst summaries, readable — the markdown renderer loads only when a report is opened.
const FindingSummary = dynamic(() => import("@/components/(playground)/analyst/finding-body").then((mod) => mod.FindingSummary), { ssr: false });

/** SHIELD: the select's value for a custom range from the page address. */
const CUSTOM_PERIOD = "custom";
const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";
const CHIP = "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300";
const CHIP_ON = "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950";
const CHIP_OFF = "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800";
const STATUS_TONE: Record<Detection["status"], string> = {
	open: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	resolved: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300",
	logged: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

function StatusBadge({ status }: { status: Detection["status"] }) {
	return <span className={`inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${STATUS_TONE[status]}`}>{getMessage().DETECTIONS_STATUS_LABELS[status]}</span>;
}

/** What a source chip says besides its name: its count, or why it shows nothing. */
function sourceNote(state: SourceState): string {
	const m = getMessage();
	if (state.status === "loading") return "…";
	if (state.status === "denied") return m.DETECTIONS_SOURCE_DENIED;
	if (state.status === "locked") return m.DETECTIONS_SOURCE_LOCKED;
	if (state.status === "error") return m.DETECTIONS_SOURCE_FAILED;
	return state.count.toLocaleString();
}

/** SHIELD: Application security — the existing controls this detection can lead to; each checks its permission on the server. */
function DetectionResponseActions({ response }: { response: DetectionResponse }) {
	if (response.kind === "edge") {
		return (
			<div className="flex flex-col gap-2" data-testid="detection-response">
				{response.client ? <EdgeBlockButton key={response.client} address={response.client} compact /> : null}
				<EdgeRuleActions row={response.event} />
			</div>
		);
	}
	const { kind: _kind, ...key } = response;
	const block = <AttackBlockButton {...key} />;
	return <div data-testid="detection-response">{key.source === "edge" ? <FeatureAccess access="collector.manage" hideWhenDenied>{block}</FeatureAccess> : block}</div>;
}

function DetectionPanel({ item, onClose, onChanged }: { item: Detection | null; onClose: () => void; onChanged: () => void }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const router = useRouter();
	const [busy, setBusy] = useState<"action" | "case" | null>(null);
	const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
	const close = () => {
		setMessage(null);
		onClose();
	};
	const act = async () => {
		if (!item?.action) return;
		setBusy("action");
		const error = await runDetectionAction(item.action);
		setBusy(null);
		if (error === null) {
			setMessage({ tone: "ok", text: m.DETECTIONS_ACTION_DONE });
			onChanged();
		} else setMessage({ tone: "error", text: error || m.DETECTIONS_ACTION_FAILED });
	};
	const openCase = async () => {
		if (!item) return;
		setBusy("case");
		const result = await openCaseFor(item, item.title);
		setBusy(null);
		if ("id" in result) router.push(`/cases?case=${encodeURIComponent(result.id)}`);
		else setMessage({ tone: "error", text: result.error || m.DETECTIONS_CASE_FAILED });
	};
	return (
		<Sheet open={Boolean(item)} onOpenChange={(open) => !open && close()}>
			<SheetContent side="right" className={`w-full overflow-y-auto ${item?.markdown ? "sm:max-w-2xl" : "sm:max-w-lg"}`} data-testid="detection-panel">
				{item ? (
					<div className="flex flex-col gap-4">
						<SheetHeader>
							<SheetTitle className="flex flex-wrap items-center gap-2">
								{item.title}
								<SeverityBadge severity={item.severity} />
								<StatusBadge status={item.status} />
							</SheetTitle>
							<SheetDescription>{m.DETECTIONS_SOURCE_ADVICE[item.source]}</SheetDescription>
						</SheetHeader>
						{/* SHIELD: AI analyst summaries, readable — the report as markdown. */}
						{item.markdown ? (
							<FindingSummary markdown={item.markdown} />
						) : item.summary ? (
							<p className="text-sm text-stone-700 dark:text-stone-200">{item.summary}</p>
						) : null}
						<dl className="border-t border-stone-200 pt-3 dark:border-stone-800">
							{[
								[m.DETECTIONS_FACT_SOURCE, m.DETECTIONS_SOURCE_LABELS[item.source]] as [string, string],
								[m.DETECTIONS_FACT_WHEN, when(item.at)] as [string, string],
								...(item.app ? [[m.DETECTIONS_FACT_APP, item.app] as [string, string]] : []),
								...item.facts,
							].map(([label, value]) => (
								<div key={label} className="flex items-baseline justify-between gap-3 py-1 text-sm">
									<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
									<dd className="break-all text-right font-medium text-stone-900 dark:text-stone-100">
										{value}
										{/* SHIELD: inline enrichment links — a CVE, GHSA, public IP or SHA-256 among the facts. */}
										<IndicatorLinks value={value} kinds={FACT_INDICATOR_KINDS} className="ml-2" />
									</dd>
								</div>
							))}
						</dl>
						{/* SHIELD: behavior drill-down — the events behind a behavior finding, by route. */}
						{item.behavior ? <BehaviorEvents key={item.id} app={item.app} drill={item.behavior} inWorkspace={inWorkspace} /> : null}
						{message ? (
							<p role="status" className={cn("text-sm", message.tone === "ok" ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300")}>
								{message.text}
							</p>
						) : null}
						{item.response ? <DetectionResponseActions key={item.id} response={item.response} /> : null}
						<div className="flex flex-wrap gap-2">
							{item.link ? (
								<Button size="sm" asChild>
									<Link href={item.link}>{m.DETECTIONS_ACTION_OPEN(m.DETECTIONS_SOURCE_LABELS[item.source])}</Link>
								</Button>
							) : null}
							{/* SHIELD: workspace isolation — a related page another workspace owns becomes Security's copy, or no link. */}
							{(item.related ?? []).map((r) => {
								const href = inWorkspace(r.href);
								return href ? (
									<Button key={r.href} size="sm" variant="outline" asChild>
										<Link href={href}>{r.label}</Link>
									</Button>
								) : null;
							})}
							{item.action ? (
								<Button size="sm" variant="outline" onClick={act} disabled={busy !== null}>
									{m.DETECTIONS_ACTION_LABELS[item.action.kind]}
								</Button>
							) : null}
							<Button size="sm" variant="outline" onClick={openCase} disabled={busy !== null}>
								{m.DETECTIONS_ACTION_CASE}
							</Button>
						</div>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

/**
 * Every detection, from every source. With `app`, embedded in that app's page
 * (SHIELD: the app hub): no page header, and only the app's detections.
 * SHIELD: security consolidation — `initialSources` starts the source chips
 * (the page's ?source=), and `onSources` hears each change to keep it there.
 */
export default function AllDetections({
	app,
	aliases,
	initialSources,
	onSources,
}: { app?: string; aliases?: AppAliases; initialSources?: readonly DetectionSource[] | null; onSources?: (sources: DetectionSource[]) => void } = {}) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	// SHIELD: the period the address asks for (the filter bar's tr/ts/te, or window=), read once mounted; nothing loads before.
	const [period, setPeriod] = useState<DetectionWindow | DetectionRange | null>(null);
	useEffect(() => {
		setPeriod(detectionPeriodFromQuery(globalThis.location?.search ?? "") ?? "7d");
	}, []);
	const [status, setStatus] = useState<DetectionStatusView>("open");
	const [sources, setSources] = useState<Set<DetectionSource>>(() => new Set(initialSources?.length ? initialSources : DETECTION_SOURCES));
	const [severity, setSeverity] = useState<"all" | "warning" | "critical">("all");
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<string | null>(null);
	// SHIELD: faceted list sidebar — the facets with no control of their own (status and layer drive the chips).
	const [facetSel, setFacetSel] = useState<{ severity?: string; app?: string; seen?: string }>({});
	const loaded = useDetections(period ?? "7d", period ? project?.id ?? null : null, app);
	const { reload } = loaded;
	const items = useMemo(() => {
		return app === undefined ? loaded.items : detectionsForApp(loaded.items, aliases ?? app);
	}, [loaded.items, app, aliases]);
	// SHIELD: on an app's page each source's count is that app's, not the environment's.
	const states = useMemo(() => {
		if (app === undefined) return loaded.sources;
		const next = { ...loaded.sources };
		for (const s of DETECTION_SOURCES) if (next[s].status === "ok") next[s] = { ...next[s], count: items.filter((d) => d.source === s).length };
		return next;
	}, [loaded.sources, items, app]);

	const base = useMemo(() => ({ sources, severity, query }), [sources, severity, query]);
	const counts = useMemo(() => statusCounts(items, base), [items, base]);
	// SHIELD: faceted list sidebar — counts from the detections already read; status and layer are the chips' state.
	const selection = useMemo(
		() => ({ ...facetSel, status: status === "all" ? undefined : status, layer: sources.size === 1 ? Array.from(sources)[0] : undefined }),
		[facetSel, status, sources]
	);
	const facets = useMemo(
		() => detectionFacetView(filterDetections(items, { ...base, status: "all", sources: new Set(DETECTION_SOURCES) }), sources, selection, new Date()),
		[items, base, sources, selection]
	);
	const shown = useMemo(() => sortDetections(facets.shown), [facets]);
	const loading = DETECTION_SOURCES.some((s) => states[s].status === "loading");
	const failed = DETECTION_SOURCES.filter((s) => states[s].status === "error");
	const selectedItem = selected ? items.find((d) => d.id === selected) ?? null : null;
	const facetLabel: Record<DetectionFacetKey, (v: string) => string> = {
		status: (v) => m.DETECTIONS_STATUS_LABELS[v as Detection["status"]] ?? v,
		severity: (v) => m.DETECTIONS_FACET_SEVERITY_LABELS[v] ?? v,
		layer: (v) => m.DETECTIONS_SOURCE_LABELS[v as DetectionSource] ?? v,
		app: (v) => v,
		seen: (v) => (v === RECENT_VALUE ? m.FACETS_LAST_24H : v),
	};
	// On one app's page the app facet would say nothing.
	const facetGroups: FacetSidebarGroup[] = (["status", "severity", "layer", "app", "seen"] as const).filter((key) => key !== "app" || app === undefined).map((key) => ({
		key,
		label: m.DETECTIONS_FACET_LABEL[key],
		total: facets.counts[key].total,
		selected: selection[key],
		values: facets.counts[key].values.map((v) => ({ value: v.value, label: facetLabel[key](v.value), count: v.count })),
	}));
	const pickSources = (next: Set<DetectionSource>) => {
		setSources(next);
		onSources?.(DETECTION_SOURCES.filter((s) => next.has(s)));
	};
	const applyFacets = (next: Record<string, string | undefined>) => {
		setStatus((next.status as DetectionStatusView | undefined) ?? "all");
		if (next.layer !== selection.layer) pickSources(new Set(next.layer ? [next.layer as DetectionSource] : DETECTION_SOURCES));
		setFacetSel({ severity: next.severity, app: next.app, seen: next.seen });
	};
	const toggleSource = (source: DetectionSource) => {
		const next = new Set(sources);
		if (next.has(source)) next.delete(source);
		else next.add(source);
		setSources(next);
		onSources?.(DETECTION_SOURCES.filter((s) => next.has(s)));
	};

	return (
		<div className={cn("flex w-full flex-col", app === undefined ? "h-full overflow-hidden" : "rounded-lg border border-stone-200 dark:border-stone-800")}>
			{app === undefined ? (
				<FeaturePageHeader eyebrow={m.NAV_GROUP_MONITOR} title={m.DETECTIONS_TITLE} description={m.DETECTIONS_PURPOSE} icon={<Sparkles className="h-4 w-4" />} tone={HEADER_TONE} />
			) : null}
			<div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<select
					aria-label={m.DETECTIONS_WINDOW}
					className={cn(SELECT_CLASSES, isDetectionRange(period) ? "w-auto max-w-xs" : "w-36")}
					value={isDetectionRange(period) ? CUSTOM_PERIOD : period ?? "7d"}
					onChange={(e) => e.target.value in DETECTION_WINDOWS && setPeriod(e.target.value as DetectionWindow)}
				>
					{isDetectionRange(period) ? <option value={CUSTOM_PERIOD}>{m.DETECTIONS_WINDOW_CUSTOM(when(period.start), when(period.end))}</option> : null}
					{(Object.keys(DETECTION_WINDOWS) as DetectionWindow[]).map((w) => (
						<option key={w} value={w}>
							{m.DETECTIONS_WINDOW_LABELS[w]}
						</option>
					))}
				</select>
				<select aria-label={m.DETECTIONS_SEVERITY} className={cn(SELECT_CLASSES, "w-44")} value={severity} onChange={(e) => setSeverity(e.target.value as typeof severity)}>
					{(["all", "warning", "critical"] as const).map((s) => (
						<option key={s} value={s}>
							{m.COMMAND_VIEW_SEVERITY_FILTER_LABELS[s]}
						</option>
					))}
				</select>
				<Input aria-label={m.DETECTIONS_SEARCH} placeholder={m.DETECTIONS_SEARCH} value={query} onChange={(e) => setQuery(e.target.value)} className="h-9 w-56" />
				<Button size="sm" variant="outline" className="ml-auto" onClick={() => void reload()} disabled={loading}>
					<RefreshCw className={cn("mr-1 h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
					{m.COMMAND_VIEW_REFRESH}
				</Button>
			</div>
			<div className="flex-1 overflow-y-auto p-4">
				<div className="flex flex-col gap-3">
					<div role="group" aria-label={m.DETECTIONS_STATUS_FILTER} className="flex flex-wrap gap-1.5">
						{DETECTION_STATUS_VIEWS.map((s) => (
							<button key={s} type="button" aria-pressed={s === status} onClick={() => setStatus(s)} className={cn(CHIP, s === status ? CHIP_ON : CHIP_OFF)}>
								{m.DETECTIONS_STATUS_VIEW_LABELS[s]} <span className="tabular-nums opacity-70">{counts[s].toLocaleString()}</span>
							</button>
						))}
					</div>
					<div role="group" aria-label={m.DETECTIONS_SOURCE_FILTER} className="flex flex-wrap gap-1.5">
						{DETECTION_SOURCES.map((s) => (
							<button
								key={s}
								type="button"
								aria-pressed={sources.has(s)}
								onClick={() => toggleSource(s)}
								title={states[s].error || undefined}
								className={cn(CHIP, sources.has(s) ? "border-stone-400 bg-stone-100 text-stone-900 dark:border-stone-600 dark:bg-stone-800 dark:text-white" : CHIP_OFF)}
							>
								{m.DETECTIONS_SOURCE_LABELS[s]} <span className="opacity-70">{sourceNote(states[s])}</span>
							</button>
						))}
					</div>
					{failed.length ? (
						<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
							{m.DETECTIONS_SOME_FAILED(failed.map((s) => m.DETECTIONS_SOURCE_LABELS[s]).join(", "))}
							<Button size="sm" variant="outline" onClick={() => void reload()}>
								{m.COMMAND_VIEW_RETRY}
							</Button>
						</div>
					) : null}
					{!project ? (
						<Empty text={m.DETECTIONS_NO_PROJECT} />
					) : loading && !items.length ? (
						<Loading />
					) : !items.length ? (
						<div className="flex flex-col gap-1">
							<Empty text={m.DETECTIONS_EMPTY} />
							<p className={MUTED}>{m.DETECTIONS_EMPTY_HINT}</p>
						</div>
					) : (
						<div className="flex flex-col gap-3 lg:flex-row lg:items-start">
							{/* SHIELD: faceted list sidebar — counts per facet beside the list; a click filters it. */}
							<FacetSidebar
								label={m.FACETS_TITLE}
								groups={facetGroups}
								onToggle={(key, value) => applyFacets(toggleFacet(selection, key, value))}
								onClear={(key) => applyFacets({ ...selection, [key]: undefined })}
								onClearAll={() => applyFacets({})}
							/>
							<div className="min-w-0 flex-1">
								{!shown.length ? (
									<Empty text={m.DETECTIONS_EMPTY_FILTERED} />
								) : (
									<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
										<Table className="text-xs">
											<TableHeader>
												<TableRow>
													<TableHead>{m.DETECTIONS_COL_SEVERITY}</TableHead>
													<TableHead>{m.DETECTIONS_COL_STATUS}</TableHead>
													<TableHead>{m.DETECTIONS_COL_SOURCE}</TableHead>
													<TableHead>{m.DETECTIONS_COL_DETECTION}</TableHead>
													<TableHead>{m.DETECTIONS_COL_APP}</TableHead>
													<TableHead>{m.DETECTIONS_COL_WHEN}</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{shown.map((d) => (
													<TableRow key={d.id} data-testid="detection-row" className="cursor-pointer" onClick={() => setSelected(d.id)}>
														<TableCell>
															<SeverityBadge severity={d.severity} />
														</TableCell>
														<TableCell>
															<StatusBadge status={d.status} />
														</TableCell>
														<TableCell className="whitespace-nowrap">{m.DETECTIONS_SOURCE_LABELS[d.source]}</TableCell>
														<TableCell className="max-w-xl">
															<button
																type="button"
																className="text-left font-medium text-sky-700 hover:underline dark:text-sky-400"
																aria-label={m.DETECTIONS_OPEN_PANEL(d.title)}
																onClick={(e) => {
																	e.stopPropagation();
																	setSelected(d.id);
																}}
															>
																{d.title}
															</button>
															{d.summary ? <div className="line-clamp-1 text-stone-500 dark:text-stone-400">{d.summary}</div> : null}
														</TableCell>
														<TableCell>
															{d.app || "—"}
															{/* SHIELD: app identity — a record that names only an Edge app or route this app shares with others. */}
															{aliases && detectionMatch(d, aliases) === "shared" ? (
																<span title={m.APPSEC_SHARED_HINT(aliases.sharedNames.concat(aliases.sharedRoutes).join(", "))} className="ml-1.5 inline-flex rounded-sm border border-stone-200 px-1 py-0.5 text-[10px] font-medium text-stone-600 dark:border-stone-700 dark:text-stone-300">
																	{m.APPSEC_SHARED_BADGE}
																</span>
															) : null}
														</TableCell>
														<TableCell className="whitespace-nowrap tabular-nums">{d.at ? when(d.at) : "—"}</TableCell>
													</TableRow>
												))}
											</TableBody>
										</Table>
									</div>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
			<DetectionPanel item={selectedItem} onClose={() => setSelected(null)} onChanged={() => void reload()} />
		</div>
	);
}
