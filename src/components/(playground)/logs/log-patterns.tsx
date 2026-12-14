"use client";

// SHIELD: log explorer — patterns. Lines with the same shape (numbers, ids,
// quoted text and emails taken out on the server) are one row with a count,
// the levels seen, when it was last seen and the latest example. "Show these
// lines" searches the list for the pattern's longest fixed text.

import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import getMessage from "@/constants/messages";
import { logSeverityBadgeClass, logSeverityLevel } from "@/lib/platform/logs/severity";
import { MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";

export type LogPatternRow = {
	pattern: string;
	count: number;
	levels: string[];
	example: string;
	firstSeen: string;
	lastSeen: string;
	services: string[];
};

const PLACEHOLDER = /<n>|<uuid>|<email>|<hex>|"…"|\?…/g;

/** The longest run of fixed text in a pattern, to search the list with. */
export function patternSearchText(pattern: string): string {
	const parts = pattern.split(PLACEHOLDER).map((p) => p.trim()).filter((p) => p.length >= 3);
	const longest = parts.sort((a, b) => b.length - a.length)[0] || "";
	return longest.slice(0, MAX_LOG_SEARCH_LENGTH);
}

/** The pattern with its placeholders marked, for display. */
function PatternText({ pattern }: { pattern: string }) {
	const pieces: React.ReactNode[] = [];
	let last = 0;
	for (const match of pattern.matchAll(PLACEHOLDER)) {
		const at = match.index ?? 0;
		if (at > last) pieces.push(pattern.slice(last, at));
		pieces.push(
			<span key={at} className="rounded-sm bg-violet-100 px-0.5 text-violet-700 dark:bg-violet-950 dark:text-violet-300">
				{match[0]}
			</span>
		);
		last = at + match[0].length;
	}
	if (last < pattern.length) pieces.push(pattern.slice(last));
	return <span className="break-all font-mono text-xs">{pieces}</span>;
}

export default function LogPatterns({
	patterns,
	state,
	error,
	onRetry,
	period,
	scope,
	onShow,
}: {
	patterns: LogPatternRow[];
	state: ChartState;
	error?: string | null;
	onRetry?: () => void;
	period: string;
	scope: string;
	onShow: (search: string) => void;
}) {
	const m = getMessage();
	const total = patterns.reduce((n, p) => n + p.count, 0) || 1;
	const effective: ChartState = state === "ready" && !patterns.length ? "empty" : state;
	const table = (
		<div className="overflow-x-auto">
			<table className="w-full text-sm">
				<thead>
					<tr className="border-b border-stone-200 text-left text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
						<th className="py-2 pr-3 font-medium">{m.LOG_EXPLORER_PATTERN}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.LOG_EXPLORER_PATTERN_COUNT}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.LOG_EXPLORER_PATTERN_SHARE}</th>
						<th className="py-2 pr-3 font-medium">{m.LOG_EXPLORER_PATTERN_LEVELS}</th>
						<th className="py-2 pr-3 font-medium">{m.LOG_EXPLORER_PATTERN_LAST_SEEN}</th>
						<th className="py-2 font-medium">
							<span className="sr-only">{m.LOG_EXPLORER_PATTERN_SHOW}</span>
						</th>
					</tr>
				</thead>
				<tbody>
					{patterns.map((p) => {
						const search = patternSearchText(p.pattern);
						return (
							<tr key={p.pattern} className="border-b border-stone-100 align-top dark:border-stone-900">
								<td className="max-w-xl py-2 pr-3">
									<PatternText pattern={p.pattern} />
									<details className="mt-1">
										<summary className="cursor-pointer text-[11px] text-stone-500 dark:text-stone-400">{m.LOG_EXPLORER_PATTERN_EXAMPLE}</summary>
										<pre className="mt-1 whitespace-pre-wrap break-all rounded-sm bg-stone-50 p-2 font-mono text-[11px] text-stone-700 dark:bg-stone-900 dark:text-stone-300">{p.example}</pre>
									</details>
								</td>
								<td className="py-2 pr-3 text-right tabular-nums">{p.count.toLocaleString()}</td>
								<td className="py-2 pr-3 text-right tabular-nums text-stone-500 dark:text-stone-400">{((p.count / total) * 100).toFixed(1)}%</td>
								<td className="py-2 pr-3">
									<div className="flex flex-wrap gap-1">
										{p.levels.map((level) => (
											<span key={level} className={`rounded-sm px-1 py-0.5 text-[10px] font-medium uppercase ${logSeverityBadgeClass(logSeverityLevel(level))}`}>
												{level}
											</span>
										))}
									</div>
								</td>
								<td className="whitespace-nowrap py-2 pr-3 font-mono text-xs text-stone-500 dark:text-stone-400">{p.lastSeen}</td>
								<td className="py-2 text-right">
									{search ? (
										<button type="button" onClick={() => onShow(search)} className="whitespace-nowrap text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
											{m.LOG_EXPLORER_PATTERN_SHOW}
										</button>
									) : null}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
	return (
		<ChartFrame
			title={m.LOG_EXPLORER_PATTERNS_TITLE}
			measure={m.LOG_EXPLORER_PATTERNS_MEASURE}
			period={period}
			scope={scope}
			state={effective}
			error={error}
			onRetry={onRetry}
			empty={m.LOG_EXPLORER_PATTERNS_EMPTY}
			table={table}
		>
			{table}
		</ChartFrame>
	);
}
