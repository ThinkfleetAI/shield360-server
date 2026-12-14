"use client";

/**
 * SHIELD: WAF & RASP — what opens the WAF tab: one sentence on what the
 * firewall does and for which routes, then each route with the way to block
 * it. Blocking goes through the same route and permission as blocking from a
 * runtime event (/api/edge/route-mode, collector.manage), which checks again
 * and audits. What is shown is what the console set: Edge does not report the
 * mode each instance is in, and a value left to its file reads as that.
 *
 * SHIELD: Edge WAF sub-tabs — compact: counts by mode, then the routes
 * grouped by app (the name before its first - or _), searchable and
 * filterable by mode; the sentence only while it is short.
 */

import { useMemo, useState } from "react";
import { RouteBlockButton } from "@/components/(playground)/detections/edge-rule-actions";
import StatusLine from "@/components/(playground)/waf-rasp/status-line";
import type { EdgeOverview } from "@/components/(playground)/waf-rasp/use-edge-overview";
import FeatureAccess from "@/components/rbac/feature-access";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { countEdgeInstances, groupWafRoutes, wafRouteStates, type WafRouteState } from "@/lib/platform/edge/waf-status";

const HINT = "text-xs text-stone-500 dark:text-stone-400";
const SELECT = "flex h-9 rounded-md border border-stone-200 bg-transparent px-3 text-sm dark:border-stone-800";
const SENTENCE_MAX_ROUTES = 6;
const OPEN_GROUPS_MAX_ROUTES = 8;
type ModeKey = "block" | "monitor" | "off" | "file";
const MODE_KEYS: readonly ModeKey[] = ["block", "monitor", "off", "file"];
const TONE: Record<ModeKey, string> = {
	block: "text-emerald-700 dark:text-emerald-400",
	monitor: "text-amber-700 dark:text-amber-400",
	off: "text-red-700 dark:text-red-400",
	file: "text-stone-600 dark:text-stone-300",
};

const modeOf = (s: WafRouteState): ModeKey => (s.enabled === false ? "off" : (s.mode ?? "file"));
/** The app a route belongs to: its name up to the first - or _. */
export const routeApp = (route: string): string => route.split(/[-_]/)[0] || route;

export default function WafStatus({ overview, onChanged, blockLocked = false }: { overview: EdgeOverview; onChanged: () => void; blockLocked?: boolean }) {
	const m = getMessage();
	// A route blocked here keeps its button, so the undo stays after the reload.
	const [touched, setTouched] = useState<string[]>([]);
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<ModeKey | "all">("all");
	const { settings, instances } = overview;
	const ready = Boolean(settings && instances);
	const states = useMemo(() => (settings && instances ? wafRouteStates(settings.waf, instances) : []), [settings, instances]);
	const counts = instances ? countEdgeInstances(instances) : { active: 0, stale: 0, never: 0, old: 0 };
	// SHIELD: Edge instances page — old instances (silent over an hour) still mean Edge is enrolled.
	const enrolled = counts.active + counts.stale + counts.never + counts.old;
	const changed = (route: string) => {
		setTouched((t) => (t.includes(route) ? t : [...t, route]));
		onChanged();
	};
	const groups = groupWafRoutes(states);
	const q = query.trim().toLowerCase();
	const shown = states.filter((s) => (filter === "all" || modeOf(s) === filter) && (!q || s.route.toLowerCase().includes(q)));
	const byApp = new Map<string, WafRouteState[]>();
	for (const s of shown) byApp.set(routeApp(s.route), [...(byApp.get(routeApp(s.route)) ?? []), s]);
	const openGroups = Boolean(q) || filter !== "all" || states.length <= OPEN_GROUPS_MAX_ROUTES;

	return (
		<>
			<StatusLine loading={!ready && overview.loading} failed={!ready && overview.failed} retry={overview.reload}>
				{enrolled === 0 ? (
					<p>{m.WAF_RASP_WAF_NO_INSTANCES}</p>
				) : states.length === 0 ? (
					<p>{m.WAF_RASP_WAF_NO_ROUTES}</p>
				) : states.length <= SENTENCE_MAX_ROUTES ? (
					<p>{m.WAF_RASP_WAF_STATUS(groups)}</p>
				) : null}
				{enrolled > 0 && counts.active === 0 ? <p className={HINT}>{m.WAF_RASP_WAF_NOT_REPORTING}</p> : null}
			</StatusLine>
			{states.length > 0 ? (
				<div className="w-full max-w-4xl space-y-3" data-testid="waf-route-summary">
					<ul className="flex flex-wrap gap-2">
						{MODE_KEYS.filter((k) => groups[k].length > 0).map((k) => (
							<li key={k}>
								<button
									type="button"
									aria-pressed={filter === k}
									onClick={() => setFilter(filter === k ? "all" : k)}
									className={`rounded-md px-3 py-1.5 text-left text-xs ring-1 ring-border-secondary ${filter === k ? "bg-bg-secondary" : "hover:bg-bg-secondary"}`}
								>
									<span className={`block text-base font-semibold ${TONE[k]}`}>{groups[k].length.toLocaleString()}</span>
									<span className="text-text-secondary">{m.WAF_ROUTES_MODE_COUNTS[k]}</span>
								</button>
							</li>
						))}
					</ul>
					<div className="flex flex-wrap items-center gap-2">
						<Input aria-label={m.WAF_ROUTES_SEARCH} placeholder={m.WAF_ROUTES_SEARCH} className="h-9 max-w-xs text-sm" value={query} onChange={(e) => setQuery(e.target.value)} />
						<select aria-label={m.WAF_ROUTES_FILTER} className={SELECT} value={filter} onChange={(e) => setFilter(e.target.value as ModeKey | "all")}>
							<option value="all">{m.WAF_ROUTES_FILTER_ALL}</option>
							{MODE_KEYS.map((k) => (
								<option key={k} value={k}>
									{m.WAF_ROUTES_MODE_COUNTS[k]}
								</option>
							))}
						</select>
					</div>
					{blockLocked ? <p className={HINT}>{m.EDGE_WAF_BLOCK_LOCKED}</p> : null}
					{shown.length === 0 ? (
						<p className={HINT}>{m.WAF_ROUTES_NO_MATCH}</p>
					) : (
						<div className="space-y-2">
							{Array.from(byApp.entries()).map(([app, rows]) => (
								<details key={app} open={openGroups} className="rounded-md border border-stone-200 dark:border-stone-800">
									<summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
										<span className="font-medium text-text-primary">{m.WAF_ROUTES_GROUP(app, rows.length)}</span>
										<span className={HINT}>
											{MODE_KEYS.map((k) => [k, rows.filter((r) => modeOf(r) === k).length] as const)
												.filter(([, n]) => n > 0)
												.map(([k, n]) => `${n.toLocaleString()} ${m.WAF_ROUTES_MODE_COUNTS[k]}`)
												.join(" · ")}
										</span>
									</summary>
									<div className="overflow-x-auto border-t border-stone-200 dark:border-stone-800">
										<Table className="text-xs">
											<TableHeader>
												<TableRow>
													<TableHead>{m.WAF_RASP_COL_ROUTE}</TableHead>
													<TableHead>{m.WAF_RASP_COL_FIREWALL}</TableHead>
													<TableHead>{m.WAF_RASP_COL_MODE}</TableHead>
													<TableHead>{m.WAF_RASP_COL_ACTION}</TableHead>
												</TableRow>
											</TableHeader>
											<TableBody>
												{rows.map((s) => (
													<TableRow key={s.route}>
														<TableCell className="font-mono">{s.route}</TableCell>
														<TableCell>{s.enabled === null ? m.EDGE_WAF_FROM_FILE : s.enabled ? m.EDGE_WAF_ON : m.EDGE_WAF_OFF}</TableCell>
														<TableCell>{s.mode ? m.EDGE_WAF_MODES[s.mode] : m.EDGE_WAF_FROM_FILE}</TableCell>
														<TableCell>
															{!blockLocked && s.enabled !== false && (s.mode !== "block" || touched.includes(s.route)) ? (
																<FeatureAccess access="collector.manage" hideWhenDenied>
																	<RouteBlockButton route={s.route} onChanged={() => changed(s.route)} />
																</FeatureAccess>
															) : null}
														</TableCell>
													</TableRow>
												))}
											</TableBody>
										</Table>
									</div>
								</details>
							))}
						</div>
					)}
					<p className={HINT}>{m.WAF_RASP_WAF_HINT}</p>
				</div>
			) : null}
		</>
	);
}
