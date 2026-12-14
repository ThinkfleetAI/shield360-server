"use client";

/**
 * SHIELD: security overview charts — Security → Overview → Charts, the
 * daily driver: the last hour as charts that drill down, each labelled with
 * what it measures, its window and its scope.
 *
 *   1. Attacks over time, by layer (Edge WAF, Edge rules, RASP, Defend),
 *      blocked (solid) or got through (striped). A category picked in 2
 *      narrows it.
 *   2. Attacks by category: click one to narrow 1, or open its events.
 *   3. The most attacked apps and routes: each opens its events.
 *   4. The busiest attackers, networks and countries: each opens its events.
 *   5. Time to block: from a client's first flagged event to the block.
 *   6. AI agent activity and denials.
 *   7. Trap and honeypot hits.
 *   8. New versus repeat attackers.
 *
 * Plain sentences at the top say what matters most. One read
 * (/api/security/overview), recorded when the page opens and asked again
 * every 30 s while the tab is visible. Every link stays in Security.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import ActiveFilters from "@/components/charts/active-filters";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { BarList, Note, SplitBar, SURFACE, type BarItem } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import { ago } from "@/components/(playground)/security/command-center/format";
import getMessage from "@/constants/messages";
import { SOV_API, SOV_LAYERS, SOV_MAX_BACKOFF_MS, SOV_POLL_MS, ttbBin, type SovBlock, type SovCallout, type SovPart, type SovSnapshot, type SovSource, type SovTop } from "@/lib/security/overview/shared";
import { RASP_ATTACKS_PATH, WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import { actorInvestigationHref } from "@/lib/security/drill/record-links";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { fmtTime, Histogram, LayerColumns, LayerLegend, SimpleColumns } from "./overview-charts";

const LINK_WINDOW = "24h";
export const wafHref = (params: Record<string, string>) => `${WAF_EVENTS_PATH}?${new URLSearchParams({ ...params, window: LINK_WINDOW }).toString()}`;
export const raspHref = (params: Record<string, string>) => `${RASP_ATTACKS_PATH}?${new URLSearchParams({ ...params, window: LINK_WINDOW }).toString()}`;

/** A part's chart state: never a zero that was not read. */
export function stateOf<T>(part: SovPart<T> | undefined, loading: boolean, isEmpty: (d: T) => boolean): ChartState {
	if (!part) return loading ? "loading" : "error";
	if (part.state === "denied") return "unavailable";
	if (part.state === "failed") return "error";
	if (part.state === "not_installed") return "empty";
	return isEmpty(part.data) ? "empty" : "ready";
}

export function calloutText(c: SovCallout): string {
	const m = getMessage();
	const attack = c.attack ? (m.RASP_ATTACK_LABELS[c.attack] ?? c.attack) : "";
	return m.SOV_CALLOUT[c.kind]({ count: c.count, subject: c.subject, attack, ratio: c.ratio });
}

/** SHIELD: security drill-down — the WAF events of one overview column: from its start to the next column's (or one width on). */
export function bucketEventsHref(buckets: { at: string }[], at: string): string | null {
	const i = buckets.findIndex((b) => b.at === at);
	const start = Date.parse(at);
	if (i < 0 || !Number.isFinite(start)) return null;
	const next = buckets[i + 1] ? Date.parse(buckets[i + 1].at) : NaN;
	const prev = buckets[i - 1] ? Date.parse(buckets[i - 1].at) : NaN;
	const width = Number.isFinite(next) ? next - start : Number.isFinite(prev) ? start - prev : 60_000;
	if (width <= 0) return null;
	return `${WAF_EVENTS_PATH}?${new URLSearchParams({ from: new Date(start).toISOString(), to: new Date(start + width).toISOString() }).toString()}`;
}

/** SHIELD: security drill-down — where a callout's sentence opens: the events it counts. */
export function calloutHref(c: SovCallout): string {
	const q = (o: Record<string, string>) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v))).toString();
	if (c.kind === "rasp_blocked" || c.kind === "rasp_through") return `${RASP_ATTACKS_PATH}?${q({ app: c.subject, attack: c.attack, decision: c.kind === "rasp_blocked" ? "blocked" : "monitored" })}`;
	if (c.kind === "edge_blocked" || c.kind === "edge_through") return `${WAF_EVENTS_PATH}?${q({ decision: c.kind === "edge_blocked" ? "blocked" : "monitored" })}`;
	if (c.kind === "traps") return `${WAF_EVENTS_PATH}?${q({ category: "decoy" })}`;
	return "/security/ai-defense#aid-roster";
}

function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
	return (
		<div role="tablist" aria-label={label} className="inline-flex rounded-sm border border-secondary">
			{options.map((o) => (
				<button
					key={o.id}
					role="tab"
					type="button"
					aria-selected={value === o.id}
					onClick={() => onChange(o.id)}
					className={cx("px-2 py-0.5 text-xs font-medium first:rounded-l last:rounded-r", value === o.id ? "bg-brand-solid text-white" : "text-secondary hover:bg-bg-secondary")}
				>
					{o.label}
				</button>
			))}
		</div>
	);
}

const topItems = (rows: SovTop[]): BarItem[] =>
	rows.map((r) => ({
		key: r.key,
		label: r.detail ? `${r.label} · ${r.detail}` : r.label,
		value: r.events,
		detail: r.blocked ? getMessage().SOV_N_BLOCKED(r.blocked) : undefined,
		tone: r.blocked >= r.events && r.events > 0 ? "info" : "danger",
	}));

/** SHIELD: drill-down — a top row opens what `href` says for it (by its key). */
const pickTop = (rows: SovTop[], href: (r: SovTop) => string | null, go: (href: string) => void) => (item: BarItem) => {
	const row = rows.find((r) => r.key === item.key);
	const to = row ? href(row) : null;
	if (to) go(to);
};

/** SHIELD: drill-down — the WAF events of one country (ISO code), or null for an unknown one. */
export const countryHref = (key: string) => (/^[A-Za-z]{2}$/.test(key) ? wafHref({ country: key.toUpperCase() }) : null);

/** SHIELD: drill-down — the decoy events of one trap column. */
export function trapBucketHref(buckets: { at: string }[], at: string): string | null {
	const href = bucketEventsHref(buckets, at);
	return href ? `${href}&category=decoy` : null;
}

const TopTable = ({ rows }: { rows: SovTop[] }) => {
	const m = getMessage();
	return (
		<table className="w-full text-xs">
			<thead>
				<tr className="text-left text-tertiary">
					<th className="py-1 font-medium">{m.SOV_COL_NAME}</th>
					<th className="py-1 text-right font-medium">{m.SOV_COL_EVENTS}</th>
					<th className="py-1 text-right font-medium">{m.SOV_BLOCKED}</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((r) => (
					<tr key={r.key} className="border-t border-secondary">
						<td className="py-1">{r.detail ? `${r.label} · ${r.detail}` : r.label}</td>
						<td className="py-1 text-right tabular-nums">{r.events.toLocaleString("en-US")}</td>
						<td className="py-1 text-right tabular-nums">{r.blocked.toLocaleString("en-US")}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
};

/** SHIELD: drill-down — the blocks in one time-to-block bin: each target opens its investigation. */
function BlockList({ blocks }: { blocks: SovBlock[] }) {
	const m = getMessage();
	if (!blocks.length) return <Note>{m.SOV_TTB_BIN_EMPTY}</Note>;
	return (
		<ul className="mt-2 flex flex-col gap-0.5 text-xs">
			{blocks.map((b) => (
				<li key={`${b.target}:${b.at}`} className="flex items-center justify-between gap-2">
					<Link href={actorInvestigationHref(b.target.includes("/") ? "network" : "ip", b.target)} className="font-mono text-brand-secondary hover:underline">
						{b.target}
					</Link>
					<span className="text-tertiary">{m.SOV_TTB_BLOCK_LINE(Math.round(b.seconds), fmtTime(b.at))}</span>
				</li>
			))}
		</ul>
	);
}

export default function SecurityOverview() {
	const m = getMessage();
	const router = useRouter();
	const go = (href: string) => router.push(href);
	const project = useRootStore(getCurrentProject) as { id?: string; name?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [category, setCategory] = useState<string | null>(null);
	const [targetTab, setTargetTab] = useState<"apps" | "routes">("apps");
	const [actorTab, setActorTab] = useState<"clients" | "networks" | "countries">("clients");
	const [now, setNow] = useState(() => Date.now());
	const [ttbPick, setTtbPick] = useState<number | null>(null);
	const [attackerPick, setAttackerPick] = useState<"new" | "repeat" | null>(null);

	// Opening the page is the recorded read; the polls continue it from the same cache.
	useEffect(() => {
		if (!projectId) return;
		void fetch(SOV_API, { headers: getRequestHeaders(), cache: "no-store" }).catch(() => undefined);
	}, [projectId, configId]);
	const poll = useLivePoll<SovSnapshot>(projectId ? `${SOV_API}?poll=1` : null, `${projectId ?? ""}|${configId ?? ""}`, { intervalMs: SOV_POLL_MS, maxBackoffMs: SOV_MAX_BACKOFF_MS, paused: false, failed: m.SOV_LOAD_FAILED });
	const data = poll.data && poll.data.attacks ? poll.data : null;
	const loading = poll.status === "loading" && !data;
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);

	const scope = project?.name || m.SOV_SCOPE_PROJECT;
	const partial = (sources: SovSource[]) => !!data && sources.some((s) => data.failed.includes(s));
	const attacks = data?.attacks.state === "ok" ? data.attacks.data : null;
	const series = useMemo(() => (attacks ? (category ? (attacks.byCategory[category] ?? []) : attacks.buckets) : []), [attacks, category]);
	const categoryLabel = (key: string) => {
		const [source, value] = key.split(":");
		return source === "edge" ? (m.SCC_CATEGORY_LABELS[value] ?? value) : (m.RASP_ATTACK_LABELS[value] ?? value);
	};

	if (!projectId) return <Note>{m.SOV_NO_PROJECT}</Note>;
	if (poll.status === "locked") return <Note>{poll.error ?? m.SOV_LOCKED}</Note>;
	if (poll.status === "denied") return <Note>{poll.error ?? m.SOV_DENIED}</Note>;

	const card = cx(SURFACE, "p-3 lg:p-4");
	const period = m.SOV_PERIOD_1H;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-xs text-tertiary" aria-live="polite">
					{m.SOV_WINDOW_NOTE}
					{poll.updatedAt ? ` · ${m.SOV_UPDATED(ago(new Date(poll.updatedAt).toISOString(), now))}` : ""}
				</span>
				<Button className="ml-auto" size="xs" color="secondary" iconLeading={RefreshCw} isLoading={poll.refreshing} onPress={poll.refresh}>
					{m.SOV_REFRESH}
				</Button>
			</div>
			{poll.status === "error" ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{data ? m.SOV_STALE(poll.error ?? m.SOV_LOAD_FAILED) : (poll.error ?? m.SOV_LOAD_FAILED)}</span>
					<Button size="xs" color="secondary" onPress={poll.refresh}>
						{m.SOV_RETRY}
					</Button>
				</div>
			) : null}

			{data?.callouts.length ? (
				<ul className={cx(card, "flex flex-col gap-1")} aria-label={m.SOV_CALLOUTS_LABEL}>
					{data.callouts.map((c) => (
						<li key={c.id} className="text-sm text-secondary">
							<Link href={calloutHref(c)} className="hover:underline">
								{calloutText(c)}
							</Link>
						</li>
					))}
				</ul>
			) : null}

			<ActiveFilters filters={category ? [{ id: "category", label: m.SOV_FILTER_CATEGORY(categoryLabel(category)), onClear: () => setCategory(null) }] : []} />

			<div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
				<section className={cx(card, "xl:col-span-2")}>
					<ChartFrame
						title={m.SOV_ATTACKS_TITLE}
						measure={m.SOV_ATTACKS_MEASURE}
						period={period}
						scope={category ? `${scope} · ${categoryLabel(category)}` : scope}
						state={stateOf(data?.attacks, loading, (d) => d.categories.length === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						onRetry={poll.refresh}
						empty={m.SOV_ATTACKS_EMPTY}
						partial={partial(["edge_series", "rasp_series"])}
						hint={m.SOV_ATTACKS_HINT}
						table={
							<table className="w-full text-xs">
								<thead>
									<tr className="text-left text-tertiary">
										<th className="py-1 font-medium">{m.SOV_COL_TIME}</th>
										{SOV_LAYERS.map((l) => (
											<th key={l} className="py-1 text-right font-medium">
												{m.SOV_LAYER_LABELS[l]}
											</th>
										))}
									</tr>
								</thead>
								<tbody>
									{series.map((b) => (
										<tr key={b.at} className="border-t border-secondary">
											<td className="py-1">
												{bucketEventsHref(series, b.at) ? (
													<Link href={bucketEventsHref(series, b.at)!} className="hover:underline">
														{fmtTime(b.at)}
													</Link>
												) : (
													fmtTime(b.at)
												)}
											</td>
											{SOV_LAYERS.map((l) => (
												<td key={l} className="py-1 text-right tabular-nums">
													{m.SOV_CELL(b.blocked[l], b.allowed[l])}
												</td>
											))}
										</tr>
									))}
								</tbody>
							</table>
						}
					>
						<div className="flex flex-col gap-2">
							{/* SHIELD: drill-down — a column opens WAF events for exactly its time (#17). */}
							<LayerColumns buckets={series} layers={SOV_LAYERS} label={m.SOV_ATTACKS_TITLE} onPick={(at) => { const href = bucketEventsHref(series, at); if (href) router.push(href); }} />
							<LayerLegend layers={SOV_LAYERS} />
						</div>
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_CATEGORIES_TITLE}
						measure={m.SOV_CATEGORIES_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.attacks, loading, (d) => d.categories.length === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={m.SOV_ATTACKS_EMPTY}
						partial={partial(["edge_series", "rasp_series"])}
						hint={m.SOV_CATEGORIES_HINT}
						table={
							<TopTable rows={(attacks?.categories ?? []).map((c) => ({ key: c.key, label: categoryLabel(c.key), detail: m.SOV_LAYER_LABELS[c.layer], events: c.blocked + c.allowed, blocked: c.blocked }))} />
						}
					>
						<BarList
							empty={m.SOV_ATTACKS_EMPTY}
							items={(attacks?.categories ?? []).slice(0, 10).map((c) => ({
								key: c.key,
								label: (
									<span>
										{categoryLabel(c.key)} <span className="text-quaternary">· {m.SOV_LAYER_LABELS[c.layer]}</span>
									</span>
								),
								value: c.blocked + c.allowed,
								detail: c.allowed ? m.SOV_N_THROUGH(c.allowed) : m.SOV_ALL_BLOCKED,
								tone: c.allowed ? "danger" : "info",
								onClick: () => setCategory((cur) => (cur === c.key ? null : c.key)),
							}))}
						/>
						{category ? (
							<a href={category.startsWith("edge:") ? wafHref({ category: category.slice(5) }) : raspHref({ attack: category.slice(5) })} className="mt-2 inline-block text-xs font-medium text-brand-secondary hover:underline">
								{m.SOV_OPEN_EVENTS(categoryLabel(category))}
							</a>
						) : null}
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_TARGETS_TITLE}
						measure={m.SOV_TARGETS_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.targets, loading, (d) => d.apps.length + d.routes.length === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={m.SOV_TARGETS_EMPTY}
						partial={partial(["shared"])}
						table={<TopTable rows={data?.targets.state === "ok" ? data.targets.data[targetTab] : []} />}
					>
						<div className="flex flex-col gap-2">
							<Tabs value={targetTab} onChange={setTargetTab} label={m.SOV_TARGETS_TITLE} options={[{ id: "apps", label: m.SOV_TAB_APPS }, { id: "routes", label: m.SOV_TAB_ROUTES }]} />
							<BarList
								empty={m.SOV_TARGETS_EMPTY}
								items={topItems(data?.targets.state === "ok" ? data.targets.data[targetTab] : [])}
								onPick={pickTop(
									data?.targets.state === "ok" ? data.targets.data[targetTab] : [],
									(r) => (targetTab === "apps" ? raspHref({ app: r.key }) : r.key.startsWith("edge:") ? wafHref({ route: r.label, ...(r.detail ? { app: r.detail } : {}) }) : raspHref({ app: r.detail ?? "" })),
									go
								)}
							/>
						</div>
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_ACTORS_TITLE}
						measure={m.SOV_ACTORS_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.actors, loading, (d) => d.clients.length + d.networks.length + d.countries.length === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={m.SOV_ACTORS_EMPTY}
						partial={partial(["shared", "networks", "countries"])}
						hint={data?.actors.state === "ok" && data.actors.data.masked ? m.SOV_MASKED_HINT : undefined}
						table={<TopTable rows={data?.actors.state === "ok" ? data.actors.data[actorTab] : []} />}
					>
						<div className="flex flex-col gap-2">
							<Tabs
								value={actorTab}
								onChange={setActorTab}
								label={m.SOV_ACTORS_TITLE}
								options={[
									{ id: "clients", label: m.SOV_TAB_CLIENTS },
									{ id: "networks", label: m.SOV_TAB_NETWORKS },
									{ id: "countries", label: m.SOV_TAB_COUNTRIES },
								]}
							/>
							<BarList
								empty={m.SOV_ACTORS_EMPTY}
								items={topItems((data?.actors.state === "ok" ? data.actors.data[actorTab] : []).map((r) => (actorTab === "countries" && !r.label ? { ...r, label: m.SOV_UNKNOWN_COUNTRY } : r)))}
								onPick={pickTop(data?.actors.state === "ok" ? data.actors.data[actorTab] : [], (r) => (actorTab === "countries" ? countryHref(r.key) : wafHref({ client: r.key })), go)}
							/>
						</div>
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_TTB_TITLE}
						measure={m.SOV_TTB_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.timeToBlock, loading, (d) => d.matched === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={data?.timeToBlock.state === "ok" && data.timeToBlock.data.unmatched ? m.SOV_TTB_UNMATCHED_ONLY(data.timeToBlock.data.unmatched) : m.SOV_TTB_EMPTY}
						partial={partial(["blocks", "shared"])}
						hint={data?.timeToBlock.state === "ok" ? m.SOV_TTB_HINT(data.timeToBlock.data.medianSeconds, data.timeToBlock.data.unmatched) : undefined}
						table={
							<table className="w-full text-xs">
								<tbody>
									{(data?.timeToBlock.state === "ok" ? data.timeToBlock.data.buckets : []).map((b) => (
										<tr key={b.upTo} className="border-t border-secondary">
											<td className="py-1">{m.SOV_TTB_BIN(b.upTo)}</td>
											<td className="py-1 text-right tabular-nums">{b.count.toLocaleString("en-US")}</td>
										</tr>
									))}
								</tbody>
							</table>
						}
					>
						{/* SHIELD: drill-down — a bin lists the clients blocked in that time, each opening its investigation (#34). */}
						<Histogram
							label={m.SOV_TTB_TITLE}
							bins={(data?.timeToBlock.state === "ok" ? data.timeToBlock.data.buckets : []).map((b) => ({ label: m.SOV_TTB_BIN(b.upTo), count: b.count }))}
							selected={ttbPick}
							onPick={(i) => setTtbPick((cur) => (cur === i ? null : i))}
						/>
						{ttbPick !== null && data?.timeToBlock.state === "ok" ? <BlockList blocks={(data.timeToBlock.data.blocks ?? []).filter((b) => ttbBin(b.seconds) === ttbPick)} /> : null}
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_AGENTS_TITLE}
						measure={m.SOV_AGENTS_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.agents, loading, (d) => d.calls === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={data?.agents.state === "not_installed" ? m.SOV_AGENTS_NOT_INSTALLED : m.SOV_AGENTS_EMPTY}
						partial={partial(["agent_calls"])}
						hint={data?.agents.state === "ok" ? m.SOV_AGENTS_HINT(data.agents.data.calls, data.agents.data.denied) : undefined}
						table={<TopTable rows={data?.agents.state === "ok" ? data.agents.data.top : []} />}
					>
						{data?.agents.state === "ok" ? (
							<div className="flex flex-col gap-2">
								<SimpleColumns buckets={data.agents.data.buckets.map((b) => ({ at: b.at, a: b.calls, b: b.denied }))} label={m.SOV_AGENTS_TITLE} primary={m.SOV_CALLS} secondary={m.SOV_DENIED_LABEL} />
								<BarList empty={m.SOV_AGENTS_EMPTY} items={data.agents.data.top.map((a) => ({ key: a.key, label: a.label, value: a.events, detail: a.blocked ? m.SOV_N_DENIED(a.blocked) : undefined, tone: a.blocked ? "info" : "neutral", onClick: () => router.push(actorInvestigationHref("agent", a.key)) }))} />
							</div>
						) : null}
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_TRAPS_TITLE}
						measure={m.SOV_TRAPS_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.traps, loading, (d) => d.total === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={m.SOV_TRAPS_EMPTY}
						partial={partial(["edge_series", "rasp_series"])}
						table={<TopTable rows={data?.traps.state === "ok" ? data.traps.data.clients : []} />}
					>
						{data?.traps.state === "ok" ? (
							<div className="flex flex-col gap-2">
								<p className="text-sm text-secondary">{m.SOV_TRAPS_TOTAL(data.traps.data.total)}</p>
								{/* SHIELD: drill-down — a column opens that column's decoy events (#34). */}
								<SimpleColumns
									buckets={data.traps.data.buckets.map((b) => ({ at: b.at, a: b.count }))}
									label={m.SOV_TRAPS_TITLE}
									primary={m.SOV_TRAP_HITS}
									onPick={(at) => {
										const href = trapBucketHref(data.traps.state === "ok" ? data.traps.data.buckets : [], at);
										if (href) go(href);
									}}
								/>
								<BarList empty={m.SOV_TRAPS_NO_CLIENTS} items={topItems(data.traps.data.clients)} onPick={pickTop(data.traps.data.clients, (r) => wafHref({ client: r.key, category: "decoy" }), go)} />
							</div>
						) : null}
					</ChartFrame>
				</section>

				<section className={card}>
					<ChartFrame
						title={m.SOV_ATTACKERS_TITLE}
						measure={m.SOV_ATTACKERS_MEASURE}
						period={period}
						scope={scope}
						state={stateOf(data?.attackers, loading, (d) => d.total === 0)}
						error={poll.error ?? m.SOV_PART_FAILED}
						empty={m.SOV_ATTACKERS_EMPTY}
						partial={partial(["shared", "repeat"])}
						hint={data?.attackers.state === "ok" ? m.SOV_ATTACKERS_HINT(data.attackers.data.sample) : undefined}
						table={
							<table className="w-full text-xs">
								<tbody>
									<tr>
										<td className="py-1">{m.SOV_NEW}</td>
										<td className="py-1 text-right tabular-nums">{data?.attackers.state === "ok" ? data.attackers.data.fresh : 0}</td>
									</tr>
									<tr className="border-t border-secondary">
										<td className="py-1">{m.SOV_REPEAT}</td>
										<td className="py-1 text-right tabular-nums">{data?.attackers.state === "ok" ? data.attackers.data.repeat : 0}</td>
									</tr>
								</tbody>
							</table>
						}
					>
						{data?.attackers.state === "ok" ? (
							<div className="flex flex-col gap-2">
								<p className="text-sm text-secondary">{m.SOV_ATTACKERS_LINE(data.attackers.data.fresh, data.attackers.data.repeat)}</p>
								<SplitBar
									empty={m.SOV_ATTACKERS_EMPTY}
									parts={[
										{ key: "new", label: m.SOV_NEW, value: data.attackers.data.fresh, tone: "warning" },
										{ key: "repeat", label: m.SOV_REPEAT, value: data.attackers.data.repeat, tone: "danger" },
									]}
									onPick={(k) => setAttackerPick((cur) => (cur === k ? null : (k as "new" | "repeat")))}
								/>
								{/* SHIELD: drill-down — the clients behind a part, each opening its events (#34). */}
								{attackerPick ? (
									<BarList
										empty={m.SOV_ATTACKERS_EMPTY}
										items={topItems((attackerPick === "new" ? data.attackers.data.freshClients : data.attackers.data.repeatClients) ?? [])}
										onPick={pickTop((attackerPick === "new" ? data.attackers.data.freshClients : data.attackers.data.repeatClients) ?? [], (r) => wafHref({ client: r.key }), go)}
									/>
								) : null}
							</div>
						) : null}
					</ChartFrame>
				</section>
			</div>
		</div>
	);
}
