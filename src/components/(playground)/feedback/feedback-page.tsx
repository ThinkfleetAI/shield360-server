"use client";

/**
 * SHIELD: user feedback — Telemetry → Feedback. What an application's users
 * thought of its AI responses (the SDKs' `feedback`): the score over time,
 * the worst-rated traces, and the score by release and by feature-flag
 * variant. Scores only; a trace's comments are on its detail page.
 */

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquareHeart } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import type { FeedbackSummary } from "@/lib/platform/feedback/read";
import { useJson } from "@/components/(playground)/releases/use-json";

const SELECT = "rounded-md border border-stone-200 bg-white px-2 py-1.5 text-sm text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";
const DAYS = [7, 30, 90];

/** A 0–1 score as a percentage. */
export const scoreText = (score: number | null) =>
	score === null ? "—" : `${(score * 100).toLocaleString("en-US", { maximumFractionDigits: 0 })}%`;

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
	return (
		<div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
			<div className="mt-1 text-xl font-semibold tabular-nums text-stone-900 dark:text-stone-100">{value}</div>
			{hint ? <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{hint}</div> : null}
		</div>
	);
}

function ScoreBar({ score }: { score: number | null }) {
	return (
		<div className="h-2 w-24 overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800" aria-hidden>
			<div className="h-full bg-stone-700 dark:bg-stone-300" style={{ width: `${Math.round((score ?? 0) * 100)}%` }} />
		</div>
	);
}

function SimpleTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						{head.map((h) => (
							<th key={h} className="py-2 pr-3 font-medium">
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((cells, i) => (
						<tr key={i} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
							{cells.map((c, j) => (
								<td key={j} className="py-2 pr-3 tabular-nums">
									{c}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function FeedbackPage() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const app = params.get("app") || "";
	const days = Number(params.get("days")) || 30;
	const setParams = (next: Record<string, string>) => {
		const q = new URLSearchParams(params.toString());
		for (const [k, v] of Object.entries(next)) {
			if (v) q.set(k, v);
			else q.delete(k);
		}
		router.replace(`/telemetry/feedback?${q.toString()}`, { scroll: false });
	};

	const all = useJson<FeedbackSummary>(`/api/telemetry/feedback?days=${days}`);
	const summary = useJson<FeedbackSummary>(app ? `/api/telemetry/feedback?days=${days}&app=${encodeURIComponent(app)}` : null);
	const data = app ? summary.data : all.data;
	const loading = app ? summary.loading : all.loading;
	const error = app ? summary.error : all.error;
	const apps = all.data?.apps || [];

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.FEEDBACK_TITLE}
				description={m.FEEDBACK_DESCRIPTION}
				icon={<MessageSquareHeart className="h-4 w-4" />}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
							{m.RELEASES_APP}
							<select className={SELECT} value={app} onChange={(e) => setParams({ app: e.target.value })}>
								<option value="">{m.FEEDBACK_ALL_APPS}</option>
								{apps.map((a) => (
									<option key={a.app || "-"} value={a.app}>
										{a.app || m.FEEDBACK_UNNAMED_APP}
									</option>
								))}
							</select>
						</label>
						<label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
							{m.FEEDBACK_PERIOD}
							<select className={SELECT} value={String(days)} onChange={(e) => setParams({ days: e.target.value })}>
								{DAYS.map((d) => (
									<option key={d} value={d}>
										{m.FEEDBACK_DAYS_OPTION(d)}
									</option>
								))}
							</select>
						</label>
					</div>
				}
			/>
			<section className="min-h-0 flex-1 space-y-4 overflow-auto bg-white p-4 dark:bg-stone-950">
				{error ? <p className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
				{loading && !data ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.RELEASES_LOADING}</p> : null}
				{data && !data.totals.rated ? (
					<Panel title={m.FEEDBACK_EMPTY_TITLE}>
						<p className="text-sm text-stone-600 dark:text-stone-300">{m.FEEDBACK_EMPTY_BODY}</p>
					</Panel>
				) : null}
				{data && data.totals.rated ? (
					<>
						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							<Tile label={m.FEEDBACK_TILE_RATED} value={data.totals.rated.toLocaleString()} />
							<Tile label={m.FEEDBACK_TILE_SCORE} value={scoreText(data.totals.score)} hint={m.FEEDBACK_SCORE_HELP} />
							<Tile label={m.FEEDBACK_TILE_POSITIVE} value={data.totals.positive.toLocaleString()} />
							<Tile label={m.FEEDBACK_TILE_NEGATIVE} value={data.totals.negative.toLocaleString()} />
						</div>
						{data.totals.withheld ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.FEEDBACK_COMMENTS_WITHHELD(data.totals.withheld)}</p> : null}
						<Panel title={m.FEEDBACK_OVER_TIME}>
							<SimpleTable
								head={[m.FEEDBACK_COLUMN_DAY, m.FEEDBACK_COLUMN_RATED, m.FEEDBACK_COLUMN_SCORE, ""]}
								rows={data.daily.map((d) => [d.day, d.rated.toLocaleString(), scoreText(d.score), <ScoreBar key="bar" score={d.score} />])}
							/>
						</Panel>
						<Panel title={m.FEEDBACK_WORST}>
							<SimpleTable
								head={[m.FEEDBACK_COLUMN_TRACE, m.FEEDBACK_COLUMN_RATED, m.FEEDBACK_COLUMN_SCORE, m.FEEDBACK_COLUMN_LAST]}
								rows={data.worst.map((w) => [
									w.spanId ? (
										<Link
											key="link"
											className="font-mono text-xs underline-offset-2 hover:underline"
											href={`/telemetry/traces/${encodeURIComponent(w.spanId)}?traceId=${encodeURIComponent(w.traceId)}&from=${encodeURIComponent("/telemetry/feedback")}`}
										>
											{w.traceId}
										</Link>
									) : (
										<span key="id" className="font-mono text-xs" title={m.FEEDBACK_TRACE_GONE}>
											{w.traceId}
										</span>
									),
									w.rated.toLocaleString(),
									scoreText(w.score),
									w.last ? formatDateTime(w.last) : "—",
								])}
							/>
						</Panel>
						<div className="grid gap-4 lg:grid-cols-2">
							<Panel title={m.FEEDBACK_BY_RELEASE}>
								{data.byRelease.length ? (
									<SimpleTable
										head={[m.RELEASES_COLUMN_RELEASE, m.FEEDBACK_COLUMN_RATED, m.FEEDBACK_COLUMN_SCORE]}
										rows={data.byRelease.map((r) => [<span key="r" className="font-mono text-xs">{r.release}</span>, r.rated.toLocaleString(), scoreText(r.score)])}
									/>
								) : (
									<p className="text-sm text-stone-600 dark:text-stone-300">{m.FEEDBACK_NO_RELEASES}</p>
								)}
							</Panel>
							<Panel title={m.FEEDBACK_BY_VARIANT}>
								{data.byVariant.length ? (
									<SimpleTable
										head={[m.FEEDBACK_COLUMN_FLAG, m.FEEDBACK_COLUMN_VARIANT, m.FEEDBACK_COLUMN_RATED, m.FEEDBACK_COLUMN_SCORE]}
										rows={data.byVariant.map((v) => [v.flag, v.variant, v.rated.toLocaleString(), scoreText(v.score)])}
									/>
								) : (
									<p className="text-sm text-stone-600 dark:text-stone-300">{m.FEEDBACK_NO_VARIANTS}</p>
								)}
							</Panel>
						</div>
					</>
				) : null}
			</section>
		</div>
	);
}
