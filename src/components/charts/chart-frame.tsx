"use client";

/**
 * SHIELD: investigation charts — the frame every chart sits in.
 *
 * It names what the chart measures, over which window and for which scope,
 * and it owns the states a chart can be in: loading, error, unavailable (the
 * role or plan may not see it), empty (the data says nothing happened — a real
 * zero) and ready, with a partial note when some sources did not answer.
 * Every chart passes a table: the same values as a list, for keyboards,
 * screen readers and anyone who wants the numbers.
 */

import { useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

export type ChartState = "loading" | "error" | "unavailable" | "empty" | "ready";

const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const SEGMENT = "px-2 py-0.5 text-xs font-medium transition-colors first:rounded-l last:rounded-r";
const SEGMENT_ON = "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900";
const SEGMENT_OFF = "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800";

export default function ChartFrame({
	title,
	measure,
	period,
	scope,
	state,
	error,
	onRetry,
	empty,
	partial,
	hint,
	table,
	children,
}: {
	title: string;
	measure: string;
	period: string;
	scope: string;
	state: ChartState;
	error?: string | null;
	onRetry?: () => void;
	/** What to say when the data holds nothing, and what to do next. */
	empty: string;
	partial?: boolean;
	hint?: string;
	table: React.ReactNode;
	children: React.ReactNode;
}) {
	const m = getMessage();
	const [asTable, setAsTable] = useState(false);
	let body: React.ReactNode;
	if (state === "loading") {
		body = (
			<div role="status" className={`flex h-40 items-center justify-center gap-2 ${MUTED}`}>
				<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
				{m.CHART_LOADING}
			</div>
		);
	} else if (state === "error") {
		body = (
			<div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				<span>{error}</span>
				{onRetry ? (
					<Button size="sm" variant="outline" onClick={onRetry}>
						{m.CHART_RETRY}
					</Button>
				) : null}
			</div>
		);
	} else if (state === "unavailable") body = <p className={MUTED}>{m.CHART_UNAVAILABLE}</p>;
	else if (state === "empty") body = <p className={MUTED}>{empty}</p>;
	else body = asTable ? table : children;

	return (
		<figure className="flex flex-col gap-2">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex flex-col">
					<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h3>
					<figcaption className="text-xs text-stone-500 dark:text-stone-400">{m.CHART_CAPTION({ measure, window: period, scope })}</figcaption>
				</div>
				{state === "ready" ? (
					<div role="group" aria-label={m.CHART_VIEW_LABEL(title)} className="inline-flex rounded-sm border border-stone-200 dark:border-stone-700">
						<button type="button" aria-pressed={!asTable} onClick={() => setAsTable(false)} className={`${SEGMENT} ${asTable ? SEGMENT_OFF : SEGMENT_ON}`}>
							{m.CHART_SHOW_CHART}
						</button>
						<button type="button" aria-pressed={asTable} onClick={() => setAsTable(true)} className={`${SEGMENT} ${asTable ? SEGMENT_ON : SEGMENT_OFF}`}>
							{m.CHART_SHOW_TABLE}
						</button>
					</div>
				) : null}
			</div>
			{state === "ready" && partial ? (
				<p role="status" className="flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-300">
					<AlertTriangle className="h-3.5 w-3.5" aria-hidden />
					{m.CHART_PARTIAL}
				</p>
			) : null}
			{body}
			{state === "ready" && hint && !asTable ? <p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p> : null}
		</figure>
	);
}
