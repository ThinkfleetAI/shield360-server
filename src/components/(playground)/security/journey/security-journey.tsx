"use client";

/**
 * SHIELD: security journey — Security → Overview → Journey: the maturity tier,
 * a milestone track (Bronze, Silver, Gold) and every recommendation derived
 * from the environment's real gaps, each checked on every read. Every number
 * narrows the table to the recommendations behind it, and each recommendation
 * opens the page where it is done (and its open apps, their own pages). People
 * who manage may dismiss with a reason or assign; they and a monitoring
 * provider's staff may comment. The routes authorize; this only shows.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { CheckCircle2, CircleDashed, Download, Medal } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { FIELD, Loading, Note, Panel, Pill, Stat, TD, TH, type Tone } from "@/components/(playground)/security/automation/parts";
import { useJson } from "@/components/(playground)/security/automation/api";
import getMessage from "@/constants/messages";
import { appSecurityHref } from "@/lib/application-security/shared";
import {
	IMPACT_WEIGHT,
	JOURNEY_CATEGORIES,
	JOURNEY_EFFORTS,
	JOURNEY_IMPACTS,
	JOURNEY_LEVELS,
	JOURNEY_STATUSES,
	SECURITY_JOURNEY_API,
	TIER_FLOOR,
	journeyCsv,
	type JourneyCategory,
	type JourneyEffort,
	type JourneyImpact,
	type JourneyLevel,
	type JourneyMilestoneState,
	type JourneyRecommendation,
	type JourneyRecommendationId,
	type JourneyStatus,
	type JourneyTier,
	type SecurityJourneyView,
} from "@/lib/security/journey/shared";
import { cx } from "@/utils/cx";
import { RecommendationDetail } from "./recommendation-detail";

export const STATUS_TONE: Record<JourneyStatus, Tone> = { done: "good", in_progress: "info", todo: "warning", not_applicable: "neutral", unknown: "danger", dismissed: "neutral" };
const MILESTONE_TONE: Record<JourneyMilestoneState, Tone> = { delivered: "good", in_progress: "info", upcoming: "neutral" };
const TIER_RING: Record<JourneyTier, string> = {
	starter: "ring-border-secondary",
	bronze: "ring-orange-300 dark:ring-orange-800",
	silver: "ring-slate-300 dark:ring-slate-600",
	gold: "ring-yellow-300 dark:ring-yellow-700",
};
/** Recommendations whose open subjects are apps, and so open that app's page. */
const APP_SUBJECTS: ReadonlySet<JourneyRecommendationId> = new Set(["visibility.sdk_all_apps", "protection.edge_all_apps", "protection.sdk_block"]);

export type JourneyFilters = {
	status: JourneyStatus | "";
	category: JourneyCategory | "";
	level: JourneyLevel | "";
	effort: JourneyEffort | "";
	impact: JourneyImpact | "";
	ids: JourneyRecommendationId[] | null;
	text: string;
};
export const NO_FILTERS: JourneyFilters = { status: "", category: "", level: "", effort: "", impact: "", ids: null, text: "" };

/** The table's rows under the filters, highest impact and lowest effort first. Pure. */
export function filterRecommendations(rows: JourneyRecommendation[], f: JourneyFilters, titleOf: (id: JourneyRecommendationId) => string): JourneyRecommendation[] {
	const text = f.text.trim().toLowerCase();
	return rows
		.filter(
			(r) =>
				(!f.status || r.status === f.status) &&
				(!f.category || r.category === f.category) &&
				(!f.level || r.level === f.level) &&
				(!f.effort || r.effort === f.effort) &&
				(!f.impact || r.impact === f.impact) &&
				(!f.ids || f.ids.includes(r.id)) &&
				(!text || titleOf(r.id).toLowerCase().includes(text) || r.subjects.some((s) => s.toLowerCase().includes(text)))
		)
		.sort((a, b) => JOURNEY_LEVELS.indexOf(a.level) - JOURNEY_LEVELS.indexOf(b.level) || IMPACT_WEIGHT[b.impact] - IMPACT_WEIGHT[a.impact] || JOURNEY_EFFORTS.indexOf(a.effort) - JOURNEY_EFFORTS.indexOf(b.effort));
}

export function subjectHref(rec: Pick<JourneyRecommendation, "id" | "href">, subject: string): string {
	if (APP_SUBJECTS.has(rec.id)) return appSecurityHref(subject);
	if (rec.id === "protection.waf_block") return appSecurityHref(subject.split(" ")[0], "protection");
	return rec.href;
}

function download(view: SecurityJourneyView, rows: JourneyRecommendation[]) {
	const m = getMessage();
	const csv = journeyCsv(
		[m.SJ_COL_ID, m.SJ_COL_RECOMMENDATION, m.SJ_COL_CATEGORY, m.SJ_COL_LEVEL, m.SJ_COL_EFFORT, m.SJ_COL_IMPACT, m.SJ_COL_STATUS, m.SJ_COL_PROGRESS, m.SJ_COL_OWNER, m.SJ_COL_DISMISS_REASON, m.SJ_COL_OPEN_ITEMS, m.SJ_COL_LINK],
		rows.map((r) => [
			r.id,
			m.SJ_REC[r.id].title,
			m.SJ_CATEGORY_LABELS[r.category],
			m.SJ_TIER_LABELS[r.level],
			m.SJ_EFFORT_LABELS[r.effort],
			m.SJ_IMPACT_LABELS[r.impact],
			m.SJ_STATUS_LABELS[r.status],
			r.progress ? `${r.progress.done}/${r.progress.total}` : "",
			r.assignee?.name ?? "",
			r.dismissed?.reason ?? "",
			[...r.subjects, ...(r.moreSubjects ? [m.SJ_MORE(r.moreSubjects)] : [])].join("; "),
			r.href,
		])
	);
	const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = `shield360-security-journey-${view.generatedAt.slice(0, 10)}.csv`;
	a.click();
	URL.revokeObjectURL(url);
}

function TierCard({ view, onShowNext }: { view: SecurityJourneyView; onShowNext: (ids: JourneyRecommendationId[]) => void }) {
	const m = getMessage();
	return (
		<section className={cx("flex flex-col gap-3 rounded-xl bg-bg-primary p-4 ring-2", TIER_RING[view.tier])} aria-labelledby="sj-tier">
			<div className="flex items-center gap-3">
				<Medal className="size-8 shrink-0 text-fg-quaternary" aria-hidden />
				<div className="flex flex-col">
					<span className="text-xs font-medium text-tertiary">{m.SJ_TIER_HEADING}</span>
					<h2 id="sj-tier" className="text-xl font-semibold text-text-primary">
						{m.SJ_TIER_LABELS[view.tier]}
					</h2>
				</div>
				<div className="ml-auto text-right">
					<span className="text-xs font-medium text-tertiary">{m.SJ_SCORE}</span>
					<p className="text-xl font-semibold text-text-primary">{view.score === null ? m.SJ_NO_SCORE : `${view.score}`}</p>
				</div>
			</div>
			{view.next ? (
				<div className="flex flex-col gap-1 text-sm text-text-secondary">
					<span>{m.SJ_NEXT(m.SJ_TIER_LABELS[view.next.tier], view.next.open.length)}</span>
					{view.next.categoriesBelowFloor.length ? (
						<span className="text-xs text-tertiary">{m.SJ_NEXT_FLOOR(TIER_FLOOR[view.next.tier], view.next.categoriesBelowFloor.map((c) => m.SJ_CATEGORY_LABELS[c]).join(", "))}</span>
					) : null}
					{view.next.open.length ? (
						<button type="button" className="self-start text-sm font-medium text-brand-secondary hover:underline" onClick={() => onShowNext(view.next!.open)}>
							{m.SJ_SHOW_NEXT}
						</button>
					) : null}
				</div>
			) : (
				<p className="text-sm text-text-secondary">{m.SJ_TOP_TIER}</p>
			)}
		</section>
	);
}

function MilestoneTrack({ view, active, onPick }: { view: SecurityJourneyView; active: JourneyLevel | ""; onPick: (l: JourneyLevel) => void }) {
	const m = getMessage();
	return (
		<Panel title={m.SJ_MILESTONES}>
			<ol className="grid grid-cols-1 gap-2 md:grid-cols-3" aria-label={m.SJ_MILESTONES}>
				{view.milestones.map((ms) => (
					<li key={ms.level}>
						<button
							type="button"
							onClick={() => onPick(ms.level)}
							aria-pressed={active === ms.level}
							aria-label={m.SJ_MILESTONE_OPEN(m.SJ_TIER_LABELS[ms.level], m.SJ_MILESTONE_LABELS[ms.state])}
							className={cx("flex w-full gap-2 rounded-lg bg-bg-secondary p-3 text-left transition hover:ring-1 hover:ring-border-primary focus-visible:ring-2 focus-visible:ring-brand", active === ms.level && "ring-2 ring-brand")}
						>
							{ms.state === "delivered" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-fg-success-primary" aria-hidden /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-fg-quaternary" aria-hidden />}
							<span className="flex min-w-0 flex-col gap-1">
								<span className="text-sm font-semibold text-text-primary">{m.SJ_TIER_LABELS[ms.level]}</span>
								<span>
									<Pill tone={MILESTONE_TONE[ms.state]}>{m.SJ_MILESTONE_LABELS[ms.state]}</Pill>
								</span>
								<span className="text-xs text-tertiary">{m.SJ_MILESTONE_PROGRESS(ms.resolved, ms.total)}</span>
							</span>
						</button>
					</li>
				))}
			</ol>
		</Panel>
	);
}

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T | ""; options: { id: T; label: string }[]; onChange: (v: T | "") => void }) {
	const m = getMessage();
	return (
		<label className="flex min-w-36 flex-col gap-1 text-xs font-medium text-tertiary">
			{label}
			<select className={FIELD} value={value} onChange={(e) => onChange(e.target.value as T | "")}>
				<option value="">{m.SJ_FILTER_ANY}</option>
				{options.map((o) => (
					<option key={o.id} value={o.id}>
						{o.label}
					</option>
				))}
			</select>
		</label>
	);
}

function JourneyBody({ view, reload }: { view: SecurityJourneyView; reload: () => void }) {
	const m = getMessage();
	const [filters, setFilters] = useState<JourneyFilters>(NO_FILTERS);
	const [open, setOpen] = useState<JourneyRecommendationId | null>(null);
	const set = (patch: Partial<JourneyFilters>) => setFilters((f) => ({ ...f, ...patch }));
	const toggle = <K extends keyof JourneyFilters>(key: K, value: JourneyFilters[K]) => setFilters((f) => ({ ...f, [key]: f[key] === value ? NO_FILTERS[key] : value }));
	const rows = useMemo(() => filterRecommendations(view.recommendations, filters, (id) => m.SJ_REC[id].title), [view.recommendations, filters, m]);
	const filtered = JSON.stringify(filters) !== JSON.stringify(NO_FILTERS);

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
				<TierCard view={view} onShowNext={(ids) => setFilters({ ...NO_FILTERS, ids })} />
				<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
					{view.categories.map((c) => (
						<Stat
							key={c.category}
							label={m.SJ_CATEGORY_LABELS[c.category]}
							value={c.score === null ? m.SJ_NO_SCORE : m.SJ_CATEGORY_SCORE(c.score, c.done, c.applicable)}
							tone={c.score === null ? "neutral" : c.score >= TIER_FLOOR.gold ? "good" : c.score >= TIER_FLOOR.silver ? "info" : "warning"}
							onClick={() => toggle("category", c.category)}
							active={filters.category === c.category}
						/>
					))}
				</div>
			</div>
			<MilestoneTrack view={view} active={filters.level} onPick={(l) => toggle("level", l)} />
			<Panel
				title={m.SJ_RECOMMENDATIONS}
				actions={
					<>
						{filtered ? (
							<Button size="sm" color="tertiary" onPress={() => setFilters(NO_FILTERS)}>
								{m.SJ_CLEAR_FILTERS}
							</Button>
						) : null}
						<Button size="sm" color="secondary" iconLeading={Download} onPress={() => download(view, rows)} isDisabled={!rows.length}>
							{m.SJ_EXPORT}
						</Button>
					</>
				}
			>
				<div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={m.SJ_STATUS_COUNTS}>
					{JOURNEY_STATUSES.filter((s) => view.counts[s] > 0).map((s) => (
						<button key={s} type="button" onClick={() => toggle("status", s)} aria-pressed={filters.status === s} className={cx("rounded-full focus-visible:ring-2 focus-visible:ring-brand", filters.status === s && "ring-2 ring-brand")}>
							<Pill tone={STATUS_TONE[s]}>{m.SJ_STATUS_COUNT(m.SJ_STATUS_LABELS[s], view.counts[s])}</Pill>
						</button>
					))}
				</div>
				<div className="mb-3 flex flex-wrap items-end gap-2">
					<label className="flex min-w-48 flex-1 flex-col gap-1 text-xs font-medium text-tertiary">
						{m.SJ_FILTER_SEARCH}
						<input className={FIELD} value={filters.text} onChange={(e) => set({ text: e.target.value })} placeholder={m.SJ_FILTER_SEARCH_HINT} />
					</label>
					<Select label={m.SJ_COL_STATUS} value={filters.status} options={JOURNEY_STATUSES.map((s) => ({ id: s, label: m.SJ_STATUS_LABELS[s] }))} onChange={(v) => set({ status: v })} />
					<Select label={m.SJ_COL_CATEGORY} value={filters.category} options={JOURNEY_CATEGORIES.map((s) => ({ id: s, label: m.SJ_CATEGORY_LABELS[s] }))} onChange={(v) => set({ category: v })} />
					<Select label={m.SJ_COL_LEVEL} value={filters.level} options={JOURNEY_LEVELS.map((s) => ({ id: s, label: m.SJ_TIER_LABELS[s] }))} onChange={(v) => set({ level: v })} />
					<Select label={m.SJ_COL_EFFORT} value={filters.effort} options={JOURNEY_EFFORTS.map((s) => ({ id: s, label: m.SJ_EFFORT_LABELS[s] }))} onChange={(v) => set({ effort: v })} />
					<Select label={m.SJ_COL_IMPACT} value={filters.impact} options={JOURNEY_IMPACTS.map((s) => ({ id: s, label: m.SJ_IMPACT_LABELS[s] }))} onChange={(v) => set({ impact: v })} />
				</div>
				{filters.ids ? <p className="mb-2 text-xs text-tertiary">{m.SJ_FILTER_NEXT(filters.ids.length)}</p> : null}
				{!rows.length ? (
					<Note>{m.SJ_EMPTY_FILTERED}</Note>
				) : (
					<div className="overflow-x-auto">
						<table className="w-full min-w-[880px]">
							<thead>
								<tr>
									<th className={TH}>{m.SJ_COL_RECOMMENDATION}</th>
									<th className={TH}>{m.SJ_COL_CATEGORY}</th>
									<th className={TH}>{m.SJ_COL_LEVEL}</th>
									<th className={TH}>{m.SJ_COL_EFFORT}</th>
									<th className={TH}>{m.SJ_COL_IMPACT}</th>
									<th className={TH}>{m.SJ_COL_STATUS}</th>
									<th className={TH}>{m.SJ_COL_OWNER}</th>
									<th className={TH}>
										<span className="sr-only">{m.SJ_COL_ACTIONS}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((r) => (
									<RecommendationRow key={r.id} rec={r} expanded={open === r.id} onToggle={() => setOpen((cur) => (cur === r.id ? null : r.id))} view={view} reload={reload} />
								))}
							</tbody>
						</table>
					</div>
				)}
				<details className="mt-3 text-xs text-tertiary">
					<summary className="cursor-pointer font-medium">{m.SJ_METHOD_TITLE}</summary>
					<p className="mt-1">{m.SJ_METHOD(TIER_FLOOR.bronze, TIER_FLOOR.silver, TIER_FLOOR.gold)}</p>
				</details>
			</Panel>
		</div>
	);
}

function RecommendationRow({ rec, expanded, onToggle, view, reload }: { rec: JourneyRecommendation; expanded: boolean; onToggle: () => void; view: SecurityJourneyView; reload: () => void }) {
	const m = getMessage();
	const copy = m.SJ_REC[rec.id];
	return (
		<>
			<tr className="border-t border-border-secondary">
				<td className={TD}>
					<button type="button" onClick={onToggle} aria-expanded={expanded} className="text-left text-sm font-medium text-text-primary hover:underline focus-visible:ring-2 focus-visible:ring-brand">
						{copy.title}
					</button>
					<p className="mt-0.5 text-xs text-tertiary">{copy.why}</p>
				</td>
				<td className={TD}>{m.SJ_CATEGORY_LABELS[rec.category]}</td>
				<td className={TD}>{m.SJ_TIER_LABELS[rec.level]}</td>
				<td className={TD}>{m.SJ_EFFORT_LABELS[rec.effort]}</td>
				<td className={TD}>{m.SJ_IMPACT_LABELS[rec.impact]}</td>
				<td className={TD}>
					<div className="flex flex-col items-start gap-1">
						<Pill tone={STATUS_TONE[rec.status]}>{m.SJ_STATUS_LABELS[rec.status]}</Pill>
						{rec.progress ? <span className="text-xs text-tertiary">{m.SJ_PROGRESS(rec.progress.done, rec.progress.total)}</span> : null}
					</div>
				</td>
				<td className={TD}>{rec.assignee ? (rec.assignee.name ?? m.SJ_UNKNOWN_PERSON) : <span className="text-tertiary">{m.SJ_UNASSIGNED}</span>}</td>
				<td className={cx(TD, "whitespace-nowrap text-right")}>
					<Link href={rec.href} className="text-sm font-medium text-brand-secondary hover:underline">
						{rec.check === "done" ? m.SJ_OPEN_PAGE : m.SJ_DO_IT}
					</Link>
				</td>
			</tr>
			{expanded ? (
				<tr className="bg-bg-secondary">
					<td className="px-3 py-3" colSpan={8}>
						<RecommendationDetail rec={rec} view={view} reload={reload} subjectHref={(s) => subjectHref(rec, s)} />
					</td>
				</tr>
			) : null}
		</>
	);
}

export default function SecurityJourney() {
	const m = getMessage();
	const view = useJson<SecurityJourneyView>(SECURITY_JOURNEY_API);
	if (view.loading && !view.data) return <Loading label={m.SJ_LOADING} />;
	if (view.denied) return <Note>{view.error ?? m.SJ_DENIED}</Note>;
	if (view.error && !view.data)
		return (
			<div className="flex flex-col items-start gap-2">
				<Note tone="error">{view.error}</Note>
				<Button size="sm" color="secondary" onPress={view.reload}>
					{m.SJ_RETRY}
				</Button>
			</div>
		);
	if (!view.data || !Array.isArray(view.data.recommendations)) return <Note>{m.SJ_EMPTY}</Note>;
	return <JourneyBody view={view.data} reload={view.reload} />;
}
