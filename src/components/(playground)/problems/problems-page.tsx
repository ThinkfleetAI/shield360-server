"use client";

// SHIELD: problems — the list (a tab of the Telemetry hub). Tiles count open,
// critical, acknowledged and closed problems and filter the list; open
// problems come first. Each row opens the problem.

import { useMemo, useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { ProblemList, ProblemView } from "@/lib/problems/shared";
import { useApm } from "@/components/(playground)/apm/use-apm";
import { fmtAgo, fmtCount } from "@/components/(playground)/apm/format";

export type ProblemFilter = "open" | "critical" | "acknowledged" | "closed" | "all";
const TILES: ProblemFilter[] = ["open", "critical", "acknowledged", "closed"];

/** Which status the server is asked for, for a filter. */
export const statusFor = (f: ProblemFilter) => (f === "closed" ? "closed" : f === "all" ? "all" : "open");

/** A filter applied to the server's rows. */
export function applyFilter(items: ProblemView[], f: ProblemFilter): ProblemView[] {
	const rows = f === "critical" ? items.filter((p) => p.severity === "critical") : f === "acknowledged" ? items.filter((p) => !!p.acknowledgedAt) : items;
	// Open first, then the newest.
	return rows.slice().sort((a, b) => Number(b.status === "open") - Number(a.status === "open") || b.startedAt.localeCompare(a.startedAt));
}

export const SEVERITY_TONE: Record<string, string> = {
	critical: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300",
	warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
	info: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
};

export default function ProblemsPage() {
	const m = getMessage();
	const [filter, setFilter] = useState<ProblemFilter>("open");
	const { data, error, loading, retry } = useApm<ProblemList>(`/api/telemetry/problems?status=${statusFor(filter)}`);
	const rows = useMemo(() => applyFilter(data?.items || [], filter), [data, filter]);

	return (
		<section className="flex flex-col gap-3 p-4">
			<div>
				<h1 className="text-base font-semibold text-stone-900 dark:text-stone-100">{m.PROBLEMS_TITLE}</h1>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.PROBLEMS_DESCRIPTION}</p>
			</div>

			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{TILES.map((t) => (
					<button
						key={t}
						type="button"
						aria-pressed={filter === t}
						onClick={() => setFilter(filter === t ? "all" : t)}
						className={`rounded-md border px-3 py-2 text-left transition-colors ${filter === t ? "border-stone-900 dark:border-stone-100" : "border-stone-200 hover:border-stone-400 dark:border-stone-800 dark:hover:border-stone-600"}`}
					>
						<span className="block text-xs text-stone-500 dark:text-stone-400">{m.PROBLEMS_TILES[t]}</span>
						<span className="block text-lg font-semibold tabular-nums text-stone-900 dark:text-stone-100">{data ? fmtCount(data.counts[t as keyof ProblemList["counts"]] ?? 0) : "—"}</span>
					</button>
				))}
			</div>

			<div role="group" aria-label={m.PROBLEMS_FILTER_LABEL} className="flex flex-wrap gap-1">
				{(["open", "closed", "all"] as const).map((f) => (
					<button
						key={f}
						type="button"
						aria-pressed={filter === f}
						onClick={() => setFilter(f)}
						className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter === f ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"}`}
					>
						{m.PROBLEMS_FILTERS[f]}
					</button>
				))}
			</div>

			{error ? (
				<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 p-3 text-sm text-rose-700 dark:border-rose-900 dark:text-rose-300">
					<span>{m.PROBLEMS_LOAD_FAILED}</span>
					<Button size="sm" variant="outline" onClick={retry}>
						{m.PROBLEMS_RETRY}
					</Button>
				</div>
			) : loading && !data ? (
				<div className="flex items-center gap-2 p-6 text-sm text-stone-500" role="status">
					<Loader2 className="h-4 w-4 animate-spin" />
				</div>
			) : !rows.length ? (
				<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					{!data || data.counts.open + data.counts.closed === 0 ? m.PROBLEMS_EMPTY : m.PROBLEMS_EMPTY_FILTERED}
				</p>
			) : (
				<ul className="divide-y divide-stone-100 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
					{rows.map((p) => (
						<li key={p.id}>
							<Link href={`/telemetry/problems/${encodeURIComponent(p.id)}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 hover:bg-stone-50 dark:hover:bg-stone-900">
								<span className={`rounded-sm px-1.5 py-0.5 text-[11px] font-medium ${SEVERITY_TONE[p.severity]}`}>{m.PROBLEM_SEVERITY_LABELS[p.severity]}</span>
								<span className="min-w-0 flex-1 basis-60 truncate text-sm font-medium text-stone-900 dark:text-stone-100">{p.title}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{m.PROBLEM_COL_ROOT}: <span className="text-stone-800 dark:text-stone-200">{p.rootLabel}</span>
								</span>
								<span className="text-xs tabular-nums text-stone-500 dark:text-stone-400">
									{m.PROBLEM_COL_SIGNALS} {p.signalCount} · {m.PROBLEM_COL_SERVICES} {p.affectedServices} · {m.PROBLEM_COL_FAILED} {fmtCount(p.failedRequests)}
								</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{p.status === "open" ? (p.acknowledgedAt ? m.PROBLEM_STATUS_LABELS.acknowledged : m.PROBLEM_STATUS_LABELS.open) : m.PROBLEM_STATUS_LABELS.closed} · {fmtAgo(Date.parse(p.startedAt))}
								</span>
							</Link>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
