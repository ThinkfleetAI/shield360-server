"use client";

// SHIELD: log triage — the Triage view. It compares a target set (the
// current filter plus "errors", or plus a clause the person picks) with a
// baseline (the same filter without that condition, over the same window)
// and lists the field values that are over-represented in the target:
// "service checkout: 62% of errors vs 4% of all logs", with a one-click
// "+ filter". The ranking is explained under the list; the reads are
// sampled and bounded on the server (lib/platform/triage/read.ts).

import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import getMessage from "@/constants/messages";
import type { FilterClause, FilterScope } from "@/lib/platform/filter-query/model";
import type { TriageSignal, TriageTarget } from "@/lib/platform/triage/model";
import { formatShare, type TriageRow } from "@/lib/platform/triage/score";
import type { ModeWindow, PartialReason } from "@/lib/platform/triage/model";
import ClauseEditor from "@/components/(playground)/filter-bar/clause-editor";
import { clauseLabel, fieldLabel } from "@/components/(playground)/filter-bar/labels";
import { ModeFailed, ModeLoading, ModeNote, PartialNote } from "./mode-parts";
import { useModeQuery } from "./use-mode-query";

export type TriageResponse = {
	unsupported?: boolean;
	window?: ModeWindow;
	totals?: { target: number; baseline: number };
	sampleLimit?: number;
	fields?: { scope: FilterScope; key: string }[];
	rows?: TriageRow[];
	partial?: PartialReason[];
};

export type ValueTarget = { scope: FilterScope; key: string; value: string };

export function triageRowText(row: TriageRow, signal: TriageSignal, target: TriageTarget): string {
	const m = getMessage();
	return m.LOG_TRIAGE_ROW(row.value, formatShare(row.targetShare), formatShare(row.baselineShare), signal, target.kind);
}

export default function TriageView({
	signal,
	body,
	onAddFilter,
	countBody,
}: {
	signal: TriageSignal;
	/** The list's request body (range, filters, environment); null while the list is not ready. */
	body: Record<string, unknown> | null;
	/** Adds the value as a filter clause; absent outside a list with the filter bar. */
	onAddFilter?: (target: ValueTarget) => void;
	/** For the clause picker's counts. */
	countBody?: () => Record<string, unknown>;
}) {
	const m = getMessage();
	const [target, setTarget] = useState<TriageTarget>({ kind: "errors" });
	const [picking, setPicking] = useState(false);
	const request = useMemo(() => (body ? { ...body, signal, target } : null), [body, signal, target]);
	const result = useModeQuery<TriageResponse>("/api/telemetry/triage", request);
	const data = result.data;
	const rows = data?.rows || [];

	const targetPicker = (
		<div role="group" aria-label={m.LOG_TRIAGE_TARGET_LABEL} className="flex flex-wrap items-center gap-1.5 text-xs">
			<span className="text-stone-500 dark:text-stone-400">{m.LOG_TRIAGE_TARGET_LABEL}</span>
			<button
				type="button"
				aria-pressed={target.kind === "errors"}
				onClick={() => setTarget({ kind: "errors" })}
				className={`rounded-md border px-2 py-1 font-medium ${
					target.kind === "errors" ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
				}`}
			>
				{signal === "logs" ? m.LOG_TRIAGE_TARGET_ERRORS : m.LOG_TRIAGE_TARGET_ERROR_SPANS}
			</button>
			{countBody ? (
				<Popover open={picking} onOpenChange={setPicking}>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-pressed={target.kind === "clause"}
							className={`max-w-[16rem] truncate rounded-md border px-2 py-1 font-medium ${
								target.kind === "clause" ? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900" : "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{target.kind === "clause" ? clauseLabel(target.clause) : m.LOG_TRIAGE_TARGET_CLAUSE}
						</button>
					</PopoverTrigger>
					<PopoverContent align="start" className="w-80 p-2">
						{picking ? (
							<ClauseEditor
								signal={signal}
								countBody={countBody}
								initial={target.kind === "clause" ? target.clause : undefined}
								onDone={(clause: FilterClause) => {
									setTarget({ kind: "clause", clause });
									setPicking(false);
								}}
								onCancel={() => setPicking(false)}
							/>
						) : null}
					</PopoverContent>
				</Popover>
			) : null}
		</div>
	);

	let content;
	if (!body || result.state === "idle" || (result.state === "loading" && !data)) content = <ModeLoading>{m.LOG_TRIAGE_LOADING}</ModeLoading>;
	else if (result.state === "error") content = <ModeFailed message={result.error} onRetry={result.retry} />;
	else if (data?.unsupported) content = <ModeNote>{m.LOG_MODES_UNSUPPORTED}</ModeNote>;
	else if (!data?.totals?.target) content = <ModeNote>{signal === "logs" ? m.LOG_TRIAGE_NO_TARGET_LOGS : m.LOG_TRIAGE_NO_TARGET_SPANS}</ModeNote>;
	else if (!rows.length) content = <ModeNote>{m.LOG_TRIAGE_NOTHING_STANDS_OUT}</ModeNote>;
	else
		content = (
			<ol className="divide-y divide-stone-100 dark:divide-stone-800" aria-busy={result.state === "loading"}>
				{rows.map((row) => (
					<li key={`${row.scope}:${row.key}:${row.value}`} data-triage-row className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
						<div className="min-w-0 flex-1">
							<p className="text-xs text-stone-500 dark:text-stone-400">{fieldLabel(row.scope, row.key)}</p>
							<p className="break-all text-sm text-stone-900 dark:text-stone-100">{triageRowText(row, signal, target)}</p>
							<div className="mt-1 flex h-1.5 w-full max-w-sm overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800" aria-hidden>
								<span className="bg-rose-500" style={{ width: `${Math.round(row.targetShare * 100)}%` }} />
							</div>
							<div className="mt-0.5 flex h-1.5 w-full max-w-sm overflow-hidden rounded-sm bg-stone-100 dark:bg-stone-800" aria-hidden>
								<span className="bg-stone-400 dark:bg-stone-500" style={{ width: `${Math.round(row.baselineShare * 100)}%` }} />
							</div>
						</div>
						<span className="shrink-0 text-[11px] tabular-nums text-stone-500 dark:text-stone-400">{m.LOG_TRIAGE_COUNTS(row.targetCount, row.baselineCount)}</span>
						{onAddFilter ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								className="h-7 shrink-0 gap-1 text-xs"
								onClick={() => onAddFilter({ scope: row.scope, key: row.key, value: row.value })}
								aria-label={m.LOG_MODES_ADD_FILTER_FOR(fieldLabel(row.scope, row.key), row.value)}
							>
								<Plus className="h-3 w-3" aria-hidden />
								{m.LOG_MODES_ADD_FILTER}
							</Button>
						) : null}
					</li>
				))}
			</ol>
		);

	return (
		<section aria-label={m.LOG_TRIAGE_TITLE} className="flex min-w-0 flex-col gap-2 rounded-md border border-stone-200 bg-white p-2 dark:border-stone-800 dark:bg-stone-950">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs text-stone-600 dark:text-stone-300">{signal === "logs" ? m.LOG_TRIAGE_PURPOSE_LOGS : m.LOG_TRIAGE_PURPOSE_SPANS}</p>
				{targetPicker}
			</div>
			{data?.totals?.target ? (
				<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.LOG_TRIAGE_TOTALS(data.totals.target, data.totals.baseline, signal)}</p>
			) : null}
			{data ? <PartialNote partial={data.partial} sampleLimit={data.sampleLimit || 0} /> : null}
			{content}
			<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.LOG_TRIAGE_METHOD}</p>
		</section>
	);
}
