"use client";

/**
 * SHIELD: risk drill-down — Security → Respond → Risk, taken apart level by
 * level until nothing is left to open: the environment's trend (each day opens
 * what changed), an entity's score (its chart, each factor with its points,
 * record count and arrivals per day, and the records behind them, newest
 * first, each linking to its own detail page; a chart day or a factor
 * narrows the records in place), and one item down to its raw record (evidence, affected assets, timeline, related items and
 * what to do next). Every chart has a table. The level lives in the URL, so
 * Back and a shared link return to it, and breadcrumbs keep the trail.
 * Presentation only: the routes authorize, scope to the current environment,
 * bound their reads and mask what the viewer may not see.
 */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import ChartFrame from "@/components/charts/chart-frame";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import { RISK_BREAKDOWN_API, RISK_ITEM_API, RISK_RECORDS_API, RISK_TREND_API, TREND_DAYS, type EntityBreakdown, type EntityRecords, type EnvTrendPoint, type FactorDay, type FactorSummary, type RiskChanges, type RiskItem, type TrendPoint } from "@/lib/security/risk/breakdown";
import type { ItemLink, RiskItemDetail } from "@/lib/security/risk/item";
import { FACTORS_BY_TYPE, HALF_LIFE_HOURS, isEntityType, isSignalSource, LOOKBACK_DAYS, RISK_CATEGORIES, riskBand, type EntityType, type RiskCategory, type SignalSource } from "@/lib/security/risk/score";
import { appSecurityHref } from "@/lib/application-security/shared";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { hrefInWorkspace } from "@/lib/workspaces/routes";
import { useJson } from "./api";
import { Loading, Note, Panel, Pill, TD, TH, when, type Tone } from "./parts";
import { ScoreBar } from "./score-bar";

// ---------- the level, in the URL ----------

export type Drill = {
	type: EntityType | "all";
	et?: EntityType;
	ek?: string;
	factor?: RiskCategory;
	src?: SignalSource;
	iid?: string;
	from?: string;
	to?: string;
};

const KEYS = ["type", "et", "ek", "factor", "src", "iid", "from", "to"] as const;

export function parseDrill(search: string): Drill {
	const p = new URLSearchParams(search);
	const t = p.get("type");
	const d: Drill = { type: isEntityType(t) ? t : "all" };
	const et = p.get("et");
	const ek = p.get("ek")?.slice(0, 200);
	if (isEntityType(et) && ek) Object.assign(d, { et, ek });
	const factor = p.get("factor");
	if (d.et && (RISK_CATEGORIES as readonly string[]).includes(factor ?? "")) d.factor = factor as RiskCategory;
	const src = p.get("src");
	const iid = p.get("iid");
	if (isSignalSource(src) && iid && /^[A-Za-z0-9_-]{1,64}$/.test(iid)) Object.assign(d, { src, iid });
	const from = p.get("from");
	const to = p.get("to");
	if (from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to))) Object.assign(d, { from, to });
	return d;
}

export function drillSearch(d: Drill): string {
	const p = new URLSearchParams();
	for (const k of KEYS) {
		const v = d[k];
		if (v && !(k === "type" && v === "all")) p.set(k, v);
	}
	const s = p.toString();
	return s ? `?${s}` : "";
}

/** The page's level, kept in the address: each step pushes history, so Back returns one level. */
export function useDrill(): [Drill, (next: Drill) => void] {
	const [drill, setDrill] = useState<Drill>(() => (typeof window === "undefined" ? { type: "all" } : parseDrill(window.location.search)));
	useEffect(() => {
		const onPop = () => setDrill(parseDrill(window.location.search));
		window.addEventListener("popstate", onPop);
		return () => window.removeEventListener("popstate", onPop);
	}, []);
	const go = useCallback((next: Drill) => {
		setDrill(next);
		if (typeof window !== "undefined") window.history.pushState(null, "", `${window.location.pathname}${drillSearch(next)}`);
	}, []);
	return [drill, go];
}

// ---------- small pieces ----------

const SEVERITY_TONE: Record<string, Tone> = { critical: "danger", high: "danger", warning: "warning", medium: "warning", info: "neutral", low: "neutral" };
const BAND_BAR: Record<"high" | "medium" | "low", string> = { high: "bg-fg-error-secondary", medium: "bg-fg-warning-secondary", low: "bg-fg-quaternary" };
const ROW_BUTTON = "w-full text-left text-sm font-medium text-brand-secondary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand rounded";
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Severity({ value }: { value: string | null }) {
	const m = getMessage();
	if (!value) return <span className="text-xs text-tertiary">{m.RISKD_NO_SEVERITY}</span>;
	return <Pill tone={SEVERITY_TONE[value] ?? "neutral"}>{m.RISKD_SEVERITY_LABELS[value] ?? value}</Pill>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-2">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-tertiary">{title}</h3>
			{children}
		</section>
	);
}

/** An item's name: its title, or what it is when it has none (a case keeps its title on the case page). */
export function itemName(i: Pick<RiskItem, "source" | "title" | "kind">): string {
	const m = getMessage();
	if (i.source === "case") return m.RISKD_CASE_ITEM;
	return i.title || i.kind;
}

function Breadcrumbs({ crumbs }: { crumbs: { label: string; onPress?: () => void }[] }) {
	const m = getMessage();
	return (
		<nav aria-label={m.RISKD_BREADCRUMBS} className="flex flex-wrap items-center gap-1 text-sm">
			{crumbs.map((c, i) => (
				<span key={`${i}-${c.label}`} className="flex items-center gap-1">
					{i > 0 ? <ChevronRight className="h-3.5 w-3.5 text-quaternary" aria-hidden /> : null}
					{c.onPress && i < crumbs.length - 1 ? (
						<button type="button" onClick={c.onPress} className="text-brand-secondary hover:underline">
							{c.label}
						</button>
					) : (
						<span className="break-all font-medium text-text-primary" aria-current={i === crumbs.length - 1 ? "page" : undefined}>
							{c.label}
						</span>
					)}
				</span>
			))}
		</nav>
	);
}

// ---------- the environment trend ----------

export function RiskTrend({ go, drill }: { go: (d: Drill) => void; drill: Drill }) {
	const m = getMessage();
	const view = useJson<{ points: EnvTrendPoint[]; partial: boolean }>(RISK_TREND_API);
	const points = view.data?.points ?? [];
	const max = Math.max(1, ...points.map((p) => p.high + p.medium));
	const open = (p: EnvTrendPoint) => go({ type: drill.type, from: p.from, to: p.to });
	const state = view.loading && !view.data ? "loading" : view.denied ? "unavailable" : view.error && !view.data ? "error" : points.every((p) => !p.total && !p.added && !p.agedOut) ? "empty" : "ready";
	return (
		<Panel>
			<ChartFrame
				title={m.RISKD_TREND_TITLE}
				measure={m.RISKD_TREND_MEASURE}
				period={m.RISKD_LAST_DAYS(TREND_DAYS)}
				scope={m.RISKD_SCOPE_ENV}
				state={state}
				error={view.error}
				onRetry={view.reload}
				empty={m.RISKD_TREND_EMPTY}
				partial={view.data?.partial}
				hint={m.RISKD_TREND_HINT}
				table={
					<div className="overflow-x-auto">
						<table className="w-full min-w-[560px]">
							<thead>
								<tr>
									<th className={TH}>{m.RISKD_COL_DAY}</th>
									<th className={TH}>{m.RISK_STAT_HIGH}</th>
									<th className={TH}>{m.RISK_STAT_MEDIUM}</th>
									<th className={TH}>{m.RISKD_COL_TOP}</th>
									<th className={TH}>{m.RISKD_COL_ADDED}</th>
									<th className={TH}>{m.RISKD_COL_AGED_OUT}</th>
								</tr>
							</thead>
							<tbody>
								{points.map((p) => (
									<tr key={p.to} className="border-t border-border-secondary">
										<td className={TD}>
											<button type="button" className={ROW_BUTTON} onClick={() => open(p)}>
												{day(p.to)}
											</button>
										</td>
										<td className={TD}>{p.high}</td>
										<td className={TD}>{p.medium}</td>
										<td className={TD}>{p.top}</td>
										<td className={TD}>{p.added}</td>
										<td className={TD}>{p.agedOut}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				}
			>
				<div className="flex h-36 items-end gap-2" role="list">
					{points.map((p) => (
						<button
							key={p.to}
							type="button"
							role="listitem"
							onClick={() => open(p)}
							aria-label={m.RISKD_TREND_POINT_LABEL(day(p.to), p.high, p.medium, p.added, p.agedOut)}
							title={m.RISKD_TREND_POINT_LABEL(day(p.to), p.high, p.medium, p.added, p.agedOut)}
							className="group flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand"
						>
							<div className="flex w-full flex-col justify-end overflow-hidden rounded-t bg-bg-tertiary group-hover:opacity-80" style={{ height: `${Math.max(4, ((p.high + p.medium) / max) * 100)}%` }}>
								<div className={BAND_BAR.medium} style={{ height: `${p.high + p.medium ? (p.medium / (p.high + p.medium)) * 100 : 0}%` }} />
								<div className={BAND_BAR.high} style={{ height: `${p.high + p.medium ? (p.high / (p.high + p.medium)) * 100 : 0}%` }} />
							</div>
							<span className="text-[11px] text-tertiary">{day(p.to)}</span>
						</button>
					))}
				</div>
			</ChartFrame>
		</Panel>
	);
}

// ---------- what changed in a window ----------

function ItemsTable({ items, onOpen, mode }: { items: RiskItem[]; onOpen: (i: RiskItem) => void; mode: "added" | "aged" }) {
	const m = getMessage();
	if (!items.length) return <Note>{m.RISKD_NO_ITEMS}</Note>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full min-w-[720px]">
				<thead>
					<tr>
						<th className={TH}>{m.RISKD_COL_ITEM}</th>
						<th className={TH}>{m.RISK_COL_ENTITY}</th>
						<th className={TH}>{m.RISKD_COL_SEVERITY}</th>
						<th className={TH}>{m.RISKD_COL_WHEN}</th>
						<th className={TH}>{m.RISKD_COL_BASE}</th>
						<th className={TH}>{mode === "aged" ? m.RISKD_COL_AGED_AT : m.RISKD_COL_REMAINING}</th>
						{mode !== "aged" ? <th className={TH}>{m.RISKD_COL_ADDS}</th> : null}
					</tr>
				</thead>
				<tbody>
					{items.map((i) => (
						<tr key={`${i.source}:${i.id}:${i.entityType}:${i.entityKey}`} className="border-t border-border-secondary">
							<td className={TD}>
								<button type="button" className={`${ROW_BUTTON} break-all`} onClick={() => onOpen(i)}>
									{itemName(i)}
								</button>
								<div className="text-xs text-tertiary">{m.ENTITY_RISK_CATEGORY_LABELS[i.category] ?? i.category}</div>
							</td>
							<td className={`${TD} break-all`}>{i.label}</td>
							<td className={TD}>
								<Severity value={i.severity} />
							</td>
							<td className={TD}>{when(i.at)}</td>
							<td className={TD}>{i.base}</td>
							<td className={TD}>{mode === "aged" ? when(i.agesOutAt) : i.remaining}</td>
							{mode !== "aged" ? <td className={`${TD} font-medium text-text-primary`}>{i.adds}</td> : null}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function ChangesView({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const q = new URLSearchParams({ from: drill.from!, to: drill.to! });
	if (drill.et && drill.ek) {
		q.set("type", drill.et);
		q.set("key", drill.ek);
	}
	const view = useJson<{ changes: RiskChanges; partial: boolean }>(`${RISK_TREND_API}?${q.toString()}`);
	const c = view.data?.changes;
	const openItem = (i: RiskItem) => go({ ...drill, src: i.source, iid: i.id });
	if (view.loading && !c) return <Loading label={m.PB_LOADING} />;
	if (view.error && !c) return <Note tone="error">{view.error}</Note>;
	if (!c) return null;
	return (
		<div className="flex flex-col gap-4">
			<Panel title={m.RISKD_CHANGES_TITLE(when(c.from), when(c.to))}>
				<p className="text-sm text-text-secondary">{m.RISKD_CHANGES_WHY(c.addedTotal, c.agedOutTotal, c.movers.length, LOOKBACK_DAYS)}</p>
				{view.data?.partial ? <p className="mt-2 text-xs text-warning-primary">{m.RISKD_PARTIAL}</p> : null}
			</Panel>
			{!drill.et ? (
				<Panel title={m.RISKD_MOVERS_TITLE}>
					{!c.movers.length ? (
						<Note>{m.RISKD_NO_MOVERS}</Note>
					) : (
						<div className="overflow-x-auto">
							<table className="w-full min-w-[520px]">
								<thead>
									<tr>
										<th className={TH}>{m.RISK_COL_ENTITY}</th>
										<th className={TH}>{m.RISK_COL_TYPE}</th>
										<th className={TH}>{m.RISKD_COL_BEFORE}</th>
										<th className={TH}>{m.RISKD_COL_AFTER}</th>
									</tr>
								</thead>
								<tbody>
									{c.movers.map((mv) => (
										<tr key={`${mv.entityType}|${mv.entityKey}`} className="border-t border-border-secondary">
											<td className={TD}>
												<button type="button" className={`${ROW_BUTTON} break-all`} onClick={() => go({ type: drill.type, et: mv.entityType, ek: mv.entityKey })}>
													{mv.label}
												</button>
											</td>
											<td className={TD}>{m.RISK_ENTITY_LABELS[mv.entityType]}</td>
											<td className={TD}>{mv.before}</td>
											<td className={TD}>
												<ScoreBar score={mv.after} />
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</Panel>
			) : null}
			<Panel title={m.RISKD_ADDED_TITLE(c.addedTotal)}>
				<ItemsTable items={c.added} onOpen={openItem} mode="added" />
				{c.addedTotal > c.added.length ? <p className="mt-2 text-xs text-tertiary">{m.RISKD_MORE(c.addedTotal - c.added.length)}</p> : null}
			</Panel>
			<Panel title={m.RISKD_AGED_TITLE(c.agedOutTotal)}>
				<ItemsTable items={c.agedOut} onOpen={openItem} mode="aged" />
				{c.agedOutTotal > c.agedOut.length ? <p className="mt-2 text-xs text-tertiary">{m.RISKD_MORE(c.agedOutTotal - c.agedOut.length)}</p> : null}
			</Panel>
		</div>
	);
}

// ---------- one entity ----------

function assetLinks(type: EntityType, key: string, label: string): ItemLink[] {
	if (type === "client_network") return [{ kind: "actor", href: `/security/investigate?network=${encodeURIComponent(key)}`, label }];
	if (type === "agent") return [{ kind: "actor", href: `/security/investigate?agent=${encodeURIComponent(key)}`, label }];
	// SHIELD: risk drill-down — an app opens on its own page, its detections, its vulnerabilities and its runtime attacks.
	if (type === "app")
		return [
			{ kind: "app", href: appSecurityHref(key), label },
			{ kind: "app_detections", href: appSecurityHref(key, "detections") },
			{ kind: "app_vulnerabilities", href: appSecurityHref(key, "vulnerabilities") },
			{ kind: "rasp", href: `/security/rasp?app=${encodeURIComponent(key)}` },
		];
	return [];
}

function Links({ links }: { links: ItemLink[] }) {
	const m = getMessage();
	const safe = links.map((l) => ({ ...l, href: hrefInWorkspace("security", l.href) })).filter((l): l is ItemLink => !!l.href);
	if (!safe.length) return null;
	return (
		<ul className="flex flex-wrap gap-2">
			{safe.map((l) => (
				<li key={`${l.kind}:${l.href}`}>
					<Link href={l.href} className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-sm font-medium text-brand-secondary ring-1 ring-border-secondary hover:bg-bg-secondary">
						{m.RISKD_LINK_LABELS[l.kind] ?? l.kind}
						{l.label ? <span className="max-w-[16rem] truncate text-tertiary">· {l.label}</span> : null}
					</Link>
				</li>
			))}
		</ul>
	);
}

const sameBucket = (a: { from?: string; to?: string }, b: { from: string; to: string }) => a.from === b.from && a.to === b.to;

/** The entity's score at the end of each day; a day's bar narrows the records below to what arrived that day (again clears it). */
function EntityTrend({ trend, selected, onPick }: { trend: TrendPoint[]; selected: { from?: string; to?: string }; onPick: (p: TrendPoint | null) => void }) {
	const m = getMessage();
	const pick = (p: TrendPoint) => onPick(sameBucket(selected, p) ? null : p);
	return (
		<ChartFrame
			title={m.RISKD_ENTITY_TREND_TITLE}
			measure={m.RISKD_ENTITY_TREND_MEASURE}
			period={m.RISKD_LAST_DAYS(TREND_DAYS)}
			scope={m.RISKD_SCOPE_ENTITY}
			state={trend.length ? "ready" : "empty"}
			empty={m.RISKD_TREND_EMPTY}
			hint={m.RISKD_ENTITY_TREND_HINT}
			table={
				<table className="w-full min-w-[420px]">
					<thead>
						<tr>
							<th className={TH}>{m.RISKD_COL_DAY}</th>
							<th className={TH}>{m.RISK_COL_SCORE}</th>
							<th className={TH}>{m.RISKD_COL_ADDED}</th>
							<th className={TH}>{m.RISKD_COL_AGED_OUT}</th>
						</tr>
					</thead>
					<tbody>
						{trend.map((p) => (
							<tr key={p.to} className="border-t border-border-secondary">
								<td className={TD}>
									<button type="button" className={ROW_BUTTON} onClick={() => pick(p)} aria-pressed={sameBucket(selected, p)}>
										{day(p.to)}
									</button>
								</td>
								<td className={TD}>{p.score}</td>
								<td className={TD}>{p.added}</td>
								<td className={TD}>{p.agedOut}</td>
							</tr>
						))}
					</tbody>
				</table>
			}
		>
			<div className="flex gap-2">
				{/* The y axis: the score, 0 to 100. */}
				<div className="flex h-28 flex-col justify-between text-right text-[11px] text-tertiary" aria-hidden>
					<span>100</span>
					<span>50</span>
					<span>0</span>
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex h-28 items-end gap-2 border-b border-l border-border-secondary pl-1" role="group" aria-label={m.RISKD_ENTITY_TREND_Y}>
						{trend.map((p) => {
							const on = sameBucket(selected, p);
							return (
								<button
									key={p.to}
									type="button"
									onClick={() => pick(p)}
									aria-pressed={on}
									aria-label={m.RISKD_ENTITY_POINT_FILTER(day(p.to), p.score, p.added, p.agedOut)}
									title={m.RISKD_ENTITY_POINT_FILTER(day(p.to), p.score, p.added, p.agedOut)}
									data-testid="risk-entity-bar"
									className={`group flex h-full min-w-0 flex-1 flex-col justify-end rounded-t focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand ${on ? "bg-bg-secondary ring-1 ring-border-brand" : ""}`}
								>
									<div className={`w-full rounded-t group-hover:opacity-80 ${BAND_BAR[riskBand(p.score)]}`} style={{ height: `${Math.max(3, p.score)}%` }} />
								</button>
							);
						})}
					</div>
					<div className="flex gap-2 pl-1" aria-hidden>
						{trend.map((p) => (
							<span key={p.to} className="min-w-0 flex-1 text-center text-[11px] text-tertiary">
								{day(p.to)}
							</span>
						))}
					</div>
					<div className="flex justify-between text-[11px] text-tertiary">
						<span>{m.RISKD_ENTITY_TREND_Y}</span>
						<span>{m.RISKD_ENTITY_TREND_X}</span>
					</div>
				</div>
			</div>
		</ChartFrame>
	);
}

/** Arrivals per day for one factor: each day narrows the records to that factor and day. */
function FactorSpark({ f, onPick }: { f: FactorSummary; onPick: (d: FactorDay) => void }) {
	const m = getMessage();
	const label = m.ENTITY_RISK_CATEGORY_LABELS[f.category] ?? f.category;
	const max = Math.max(1, ...f.trend.map((d) => d.count));
	return (
		<div className="flex h-8 items-end gap-0.5" role="list" aria-label={m.RISKD_FACTOR_TREND_LABEL(label)}>
			{f.trend.map((d) => (
				<button
					key={d.to}
					type="button"
					role="listitem"
					disabled={!d.count}
					onClick={() => onPick(d)}
					aria-label={m.RISKD_FACTOR_DAY_LABEL(label, day(d.to), d.count)}
					title={m.RISKD_FACTOR_DAY_LABEL(label, day(d.to), d.count)}
					className="flex h-full w-2.5 flex-col justify-end rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand enabled:hover:opacity-80"
				>
					<div className={`w-full rounded-sm ${d.count ? "bg-fg-brand-secondary" : "bg-bg-tertiary"}`} style={{ height: `${d.count ? Math.max(15, (d.count / max) * 100) : 8}%` }} />
				</button>
			))}
		</div>
	);
}

function FactorsTable({ type, factors, active, onFactor, onDay }: { type: EntityType; factors: FactorSummary[]; active?: RiskCategory; onFactor: (c: RiskCategory) => void; onDay: (c: RiskCategory, d: FactorDay) => void }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto">
			<table className="w-full min-w-[760px]" data-testid="risk-factors">
				<thead>
					<tr>
						<th className={TH}>{m.RISKD_COL_FACTOR}</th>
						<th className={TH}>{m.RISKD_COL_CONTRIBUTION}</th>
						<th className={TH}>{m.RISKD_COL_COUNT(LOOKBACK_DAYS)}</th>
						<th className={TH}>{m.RISKD_COL_FACTOR_TREND(TREND_DAYS)}</th>
						<th className={TH}>{m.RISKD_COL_LATEST}</th>
					</tr>
				</thead>
				<tbody>
					{factors.map((f) => {
						const label = m.ENTITY_RISK_CATEGORY_LABELS[f.category] ?? f.category;
						const none = !f.count && !f.trend.some((d) => d.count);
						return (
							<tr key={f.category} className={`border-t border-border-secondary ${active === f.category ? "bg-bg-secondary" : ""}`}>
								<td className={TD}>
									<button type="button" className={ROW_BUTTON} onClick={() => onFactor(f.category)} aria-pressed={active === f.category}>
										{label}
									</button>
									<div className="text-xs text-tertiary">{m.RISKD_WEIGHT_RULES[f.category]}</div>
								</td>
								<td className={TD}>{f.points > 0 ? <span className="font-medium text-text-primary">{m.RISKD_SHARE(f.points, f.share)}</span> : <span className="text-tertiary">{m.RISKD_NO_POINTS}</span>}</td>
								<td className={TD}>{none ? <span className="text-tertiary">{m.RISKD_FACTOR_NONE_FOR(label, m.RISK_ENTITY_LABELS[type], LOOKBACK_DAYS)}</span> : f.count.toLocaleString()}</td>
								<td className={TD}>
									<FactorSpark f={f} onPick={(d) => onDay(f.category, d)} />
								</td>
								<td className={TD}>{f.latestAt ? when(f.latestAt) : <span className="text-tertiary">{m.RISKD_NEVER}</span>}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** The records behind the score: the entity's alerts, automatic responses and cases in the window, newest first, each opening its own detail page. */
function RecordsPanel({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const et = drill.et!;
	const ek = drill.ek!;
	const q = new URLSearchParams({ type: et, key: ek });
	if (drill.factor) q.set("factor", drill.factor);
	if (drill.from && drill.to) {
		q.set("from", drill.from);
		q.set("to", drill.to);
	}
	const view = useJson<{ records: EntityRecords; partial: boolean }>(`${RISK_RECORDS_API}?${q.toString()}`);
	const r = view.data?.records;
	const factorLabel = drill.factor ? (m.ENTITY_RISK_CATEGORY_LABELS[drill.factor] ?? drill.factor) : null;
	const windowLabel = drill.from && drill.to ? m.RISKD_RECORDS_ON(day(drill.to)) : m.RISKD_RECORDS_LAST(LOOKBACK_DAYS);
	const clear = (what: "factor" | "day") => go(what === "factor" ? { ...drill, factor: undefined } : { ...drill, from: undefined, to: undefined });
	const never = drill.factor && !FACTORS_BY_TYPE[et].includes(drill.factor);
	return (
		<Panel title={m.RISKD_RECORDS_TITLE} actions={r ? <span className="text-xs text-tertiary">{m.RISKD_RECORDS_COUNT(r.items.length, r.total)}</span> : null}>
			<div className="flex flex-col gap-3">
				<div className="flex flex-wrap items-center gap-2 text-xs" data-testid="risk-record-filters">
					<span className="text-tertiary">{m.RISKD_RECORDS_SHOWING(factorLabel ?? m.RISKD_ALL_FACTORS, windowLabel)}</span>
					{factorLabel ? (
						<button type="button" onClick={() => clear("factor")} className="rounded-full px-2 py-0.5 font-medium text-brand-secondary ring-1 ring-border-secondary hover:bg-bg-secondary">
							{m.RISKD_CLEAR_FILTER(factorLabel)}
						</button>
					) : null}
					{drill.from && drill.to ? (
						<button type="button" onClick={() => clear("day")} className="rounded-full px-2 py-0.5 font-medium text-brand-secondary ring-1 ring-border-secondary hover:bg-bg-secondary">
							{m.RISKD_CLEAR_FILTER(day(drill.to))}
						</button>
					) : null}
				</div>
				{view.loading && !r ? (
					<Loading label={m.PB_LOADING} />
				) : view.denied ? (
					<Note>{view.error ?? m.PB_DENIED}</Note>
				) : view.error && !r ? (
					<Note tone="error">{view.error}</Note>
				) : !r ? null : !r.items.length ? (
					<Note>
						{never
							? m.RISKD_RECORDS_NEVER(factorLabel!, m.RISK_ENTITY_LABELS[et])
							: m.RISKD_RECORDS_NONE(factorLabel ?? m.RISKD_ALL_FACTORS, m.RISK_ENTITY_LABELS[et], windowLabel)}
					</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[860px]" data-testid="risk-records">
							<thead>
								<tr>
									<th className={TH}>{m.RISKD_COL_WHEN}</th>
									<th className={TH}>{m.RISKD_COL_FACTOR}</th>
									<th className={TH}>{m.RISKD_COL_RECORD}</th>
									<th className={TH}>{m.RISKD_COL_SEVERITY}</th>
									<th className={TH}>{m.RISKD_COL_BASE}</th>
									<th className={TH}>{m.RISKD_COL_ADDS}</th>
									<th className={TH}>{m.RISKD_COL_OPEN}</th>
								</tr>
							</thead>
							<tbody>
								{r.items.map((i) => {
									// SHIELD: workspace isolation — a detail page another workspace owns (an alert's is Engineering's) is linked only where this workspace may open it; the full record always opens here.
									const detail = i.href ? inWorkspace(i.href) : null;
									const event = i.eventHref ? inWorkspace(i.eventHref) : null;
									return (
										<tr key={`${i.source}:${i.id}`} className="border-t border-border-secondary">
											<td className={`${TD} whitespace-nowrap`}>{when(i.at)}</td>
											<td className={TD}>{m.ENTITY_RISK_CATEGORY_LABELS[i.category] ?? i.category}</td>
											<td className={TD}>
												<button type="button" className={`${ROW_BUTTON} break-all`} onClick={() => go({ ...drill, src: i.source, iid: i.id })}>
													{itemName(i)}
												</button>
												<div className="text-xs text-tertiary">{m.RISKD_SOURCE_LABELS[i.source]}</div>
											</td>
											<td className={TD}>
												<Severity value={i.severity} />
											</td>
											<td className={TD}>{i.base}</td>
											<td className={`${TD} font-medium text-text-primary`}>{i.adds}</td>
											<td className={TD}>
												<div className="flex flex-col gap-1">
													{detail ? (
														<Link href={detail} className="text-sm font-medium text-brand-secondary hover:underline">
															{m.RISKD_OPEN_DETAIL[i.source]}
														</Link>
													) : null}
													{event ? (
														<Link href={event} className="text-sm font-medium text-brand-secondary hover:underline">
															{m.RISKD_OPEN_EVENT}
														</Link>
													) : null}
													<button type="button" className="text-left text-sm font-medium text-brand-secondary hover:underline" onClick={() => go({ ...drill, src: i.source, iid: i.id })}>
														{m.RISKD_OPEN_RECORD}
													</button>
												</div>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
						{r.total > r.items.length ? <p className="mt-2 text-xs text-tertiary">{m.RISKD_RECORDS_MORE(r.total - r.items.length)}</p> : null}
					</div>
				)}
				{view.data?.partial ? <p className="text-xs text-warning-primary">{m.RISKD_PARTIAL}</p> : null}
			</div>
		</Panel>
	);
}

type EntityPayload = { breakdown: EntityBreakdown | null; trend: TrendPoint[]; factors?: FactorSummary[]; stored?: { score: number; computedAt: string } | null; partial: boolean };

function EntityView({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const et = drill.et!;
	const ek = drill.ek!;
	const view = useJson<EntityPayload>(`${RISK_BREAKDOWN_API}?type=${et}&key=${encodeURIComponent(ek)}`);
	const b = view.data?.breakdown;
	if (view.loading && !view.data) return <Loading label={m.PB_LOADING} />;
	if (view.denied) return <Note>{view.error ?? m.PB_DENIED}</Note>;
	if (view.error && !view.data) return <Note tone="error">{view.error}</Note>;
	if (!view.data) return null;
	const base: Drill = { type: drill.type, et, ek };
	const filters: Drill = { ...base, factor: drill.factor, from: drill.from, to: drill.to };
	const factors = Array.isArray(view.data.factors) ? view.data.factors : [];
	const items = b ? b.factors.reduce((n, f) => n + f.signals, 0) : 0;
	const stored = view.data.stored;
	const active = drill.factor ? factors.find((f) => f.category === drill.factor) : undefined;
	const activeLabel = drill.factor ? (m.ENTITY_RISK_CATEGORY_LABELS[drill.factor] ?? drill.factor) : "";
	return (
		<div className="flex flex-col gap-4">
			<Panel title={b?.label ?? ek} actions={b ? <ScoreBar score={b.score} /> : null}>
				<div className="flex flex-col gap-3">
					<p className="text-sm text-text-secondary">{b ? m.RISKD_ENTITY_WHY(m.RISK_ENTITY_LABELS[et], b.score, b.raw, b.factors.length, items, LOOKBACK_DAYS, HALF_LIFE_HOURS / 24) : m.RISKD_ENTITY_NONE(LOOKBACK_DAYS)}</p>
					{!b && stored ? <p className="text-sm text-text-secondary">{m.RISKD_ENTITY_STORED(stored.score, when(stored.computedAt))}</p> : null}
					{view.data.partial ? <p className="text-xs text-warning-primary">{m.RISKD_PARTIAL}</p> : null}
					<Links links={assetLinks(et, ek, b?.label ?? ek)} />
				</div>
			</Panel>
			<Panel>
				<EntityTrend trend={view.data.trend} selected={{ from: drill.from, to: drill.to }} onPick={(p) => go({ ...filters, from: p?.from, to: p?.to })} />
			</Panel>
			<Panel title={m.RISKD_FACTORS_TITLE}>
				{factors.length ? (
					<FactorsTable
						type={et}
						factors={factors}
						active={drill.factor}
						onFactor={(c) => go({ ...filters, factor: drill.factor === c ? undefined : c })}
						onDay={(c, d) => go({ ...filters, factor: c, from: d.from, to: d.to })}
					/>
				) : (
					<Note>{m.RISKD_ENTITY_NONE(LOOKBACK_DAYS)}</Note>
				)}
				{drill.factor ? (
					<p className="mt-3 text-sm text-text-secondary">
						{active && active.points > 0 && b ? m.RISKD_FACTOR_WHY(activeLabel, active.points, b.score, active.share, active.count) : m.RISKD_FACTOR_NONE(activeLabel)}
					</p>
				) : null}
			</Panel>
			<RecordsPanel key={`${drill.factor ?? ""}|${drill.from ?? ""}|${drill.to ?? ""}`} drill={filters} go={go} />
		</div>
	);
}

// ---------- one item, down to its raw record ----------

function ItemView({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const view = useJson<{ item: RiskItemDetail }>(`${RISK_ITEM_API}/${drill.src}/${encodeURIComponent(drill.iid!)}`);
	const i = view.data?.item;
	if (view.loading && !i) return <Loading label={m.PB_LOADING} />;
	if (view.denied) return <Note>{view.error ?? m.PB_DENIED}</Note>;
	if (view.error && !i) return <Note tone="error">{view.error}</Note>;
	if (!i) return null;
	const category = m.ENTITY_RISK_CATEGORY_LABELS[i.category] ?? i.category;
	return (
		<div className="flex flex-col gap-4">
			<Panel title={itemName(i)} actions={<Severity value={i.severity} />}>
				<div className="flex flex-col gap-5">
					<Section title={m.RISKD_WHY}>
						<p className="text-sm text-text-secondary">
							{i.points.counts
								? m.RISKD_ITEM_WHY(category, i.points.base, i.points.remaining, i.points.halfLives, HALF_LIFE_HOURS / 24, when(i.points.agesOutAt))
								: m.RISKD_ITEM_NOT_COUNTING(category, i.points.base)}
						</p>
						<p className="text-xs text-tertiary">{m.RISKD_WEIGHT_RULES[i.category]}</p>
					</Section>
					<Section title={m.RISKD_EVIDENCE}>
						<dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
							<dt className="text-tertiary">{m.RISKD_FIELD_KIND}</dt>
							<dd className="break-all text-text-primary">{i.kind}</dd>
							<dt className="text-tertiary">{m.RISKD_FIELD_SOURCE}</dt>
							<dd className="text-text-primary">{m.RISKD_SOURCE_LABELS[i.source]}</dd>
							{i.status ? (
								<>
									<dt className="text-tertiary">{m.RISKD_FIELD_STATUS}</dt>
									<dd className="text-text-primary">{i.status}</dd>
								</>
							) : null}
							<dt className="text-tertiary">{m.RISKD_COL_WHEN}</dt>
							<dd className="text-text-primary">{when(i.at)}</dd>
						</dl>
						{i.summary ? <p className="whitespace-pre-wrap break-words rounded-lg bg-bg-secondary p-3 text-sm text-text-secondary">{i.summary}</p> : null}
					</Section>
					<Section title={m.RISKD_ASSETS}>
						{!i.entities.length ? (
							<Note>{m.RISKD_NO_ASSETS}</Note>
						) : (
							<ul className="flex flex-col gap-2">
								{i.entities.map((e) => (
									<li key={`${e.entityType}|${e.entityKey}`} className="flex flex-wrap items-center gap-3">
										<button type="button" className="break-all text-sm font-medium text-brand-secondary hover:underline" onClick={() => go({ type: drill.type, et: e.entityType, ek: e.entityKey })}>
											{e.label}
										</button>
										<span className="text-xs text-tertiary">{m.RISK_ENTITY_LABELS[e.entityType]}</span>
										{e.score !== null ? <ScoreBar score={e.score} /> : <span className="text-xs text-tertiary">{m.RISKD_NOT_SCORED}</span>}
									</li>
								))}
							</ul>
						)}
					</Section>
					<Section title={m.RISKD_TIMELINE}>
						<ol className="flex flex-col gap-1 border-l border-border-secondary pl-3 text-sm">
							{i.timeline.map((t, n) => (
								<li key={`${t.at}-${n}`} className="text-text-secondary">
									<span className="text-tertiary">{when(t.at)}</span> · {m.RISKD_TIMELINE_LABELS[t.what] ?? t.what}
									{t.detail ? <span className="text-tertiary"> · {t.detail}</span> : null}
								</li>
							))}
						</ol>
					</Section>
					<Section title={m.RISKD_NEXT}>
						<p className="text-sm text-text-secondary">{m.RISKD_NEXT_ACTIONS[i.category]}</p>
						<Links links={i.links} />
					</Section>
					<Section title={m.RISKD_RELATED(i.related.length)}>
						{!i.related.length ? (
							<Note>{m.RISKD_NO_RELATED}</Note>
						) : (
							<table className="w-full">
								<tbody>
									{i.related.map((r) => (
										<tr key={`${r.source}:${r.id}`} className="border-t border-border-secondary">
											<td className={TD}>
												<button type="button" className={`${ROW_BUTTON} break-all`} onClick={() => go({ ...drill, src: r.source, iid: r.id })}>
													{itemName(r)}
												</button>
											</td>
											<td className={TD}>
												<Severity value={r.severity} />
											</td>
											<td className={TD}>{when(r.at)}</td>
										</tr>
									))}
								</tbody>
							</table>
						)}
					</Section>
					<Section title={m.RISKD_RAW}>
						<p className="text-xs text-tertiary">{m.RISKD_RAW_HINT}</p>
						<pre className="max-h-96 overflow-auto rounded-lg bg-bg-secondary p-3 text-xs text-text-secondary">{JSON.stringify(i.record, null, 2)}</pre>
					</Section>
				</div>
			</Panel>
		</div>
	);
}

// ---------- the level shown, with its trail ----------

export function DrillLevel({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const entityLabel = drill.et === "person" && drill.ek ? m.RISK_PERSON_LABEL(drill.ek.slice(0, 6)) : drill.ek;
	const crumbs: { label: string; onPress?: () => void }[] = [{ label: m.RISK_NAV, onPress: () => go({ type: drill.type }) }];
	if (drill.et && drill.ek) crumbs.push({ label: entityLabel ?? drill.ek, onPress: () => go({ type: drill.type, et: drill.et, ek: drill.ek }) });
	// SHIELD: risk drill-down — on an entity, a factor and a day filter its records in place (ChangesView is the environment's day).
	if (drill.factor) crumbs.push({ label: m.ENTITY_RISK_CATEGORY_LABELS[drill.factor] ?? drill.factor, onPress: () => go({ type: drill.type, et: drill.et, ek: drill.ek, factor: drill.factor }) });
	if (drill.from && drill.to) crumbs.push({ label: drill.et ? day(drill.to) : m.RISKD_CHANGES_CRUMB(day(drill.to)), onPress: () => go({ type: drill.type, et: drill.et, ek: drill.ek, factor: drill.factor, from: drill.from, to: drill.to }) });
	if (drill.src && drill.iid) crumbs.push({ label: m.RISKD_SOURCE_LABELS[drill.src] });
	const body =
		drill.src && drill.iid ? (
			<ItemView key={`${drill.src}:${drill.iid}`} drill={drill} go={go} />
		) : drill.et ? (
			<EntityView key={`${drill.et}|${drill.ek}`} drill={drill} go={go} />
		) : drill.from && drill.to ? (
			<ChangesView key={`${drill.from}|${drill.to}`} drill={drill} go={go} />
		) : null;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<Breadcrumbs crumbs={crumbs} />
				<Button size="sm" color="secondary" onPress={() => (typeof window !== "undefined" && window.history.length > 1 ? window.history.back() : go({ type: drill.type }))}>
					{m.RISKD_BACK}
				</Button>
			</div>
			{body}
		</div>
	);
}

export const isDrilled = (d: Drill) => !!(d.et || (d.src && d.iid) || (d.from && d.to));
