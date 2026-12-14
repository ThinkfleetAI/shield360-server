"use client";

// SHIELD: application logs — full-text search on log bodies. The text goes to
// the server as `selectedConfig.search` and is matched there, case-insensitive,
// as a bound parameter (lib/platform/observability.ts); it is committed after
// a pause in typing or on Enter, so each keystroke is not a query.

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { MAX_LOG_SEARCH_LENGTH } from "@/lib/platform/logs/filters";

const COMMIT_AFTER_MS = 500;

export default function LogSearch() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const applied = typeof filter.selectedConfig?.search === "string" ? filter.selectedConfig.search : "";
	const [text, setText] = useState(applied);
	const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

	// A search set elsewhere (the URL, Clear Filters) shows here.
	useEffect(() => setText(applied), [applied]);
	useEffect(() => () => {
		if (timer.current) clearTimeout(timer.current);
	}, []);

	const commit = (value: string) => {
		if (timer.current) clearTimeout(timer.current);
		const next = value.trim();
		if (next === applied) return;
		updateFilter("selectedConfig", { search: next || undefined });
	};

	return (
		<div className="relative w-56 shrink-0">
			<Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" aria-hidden />
			<Input
				type="search"
				value={text}
				maxLength={MAX_LOG_SEARCH_LENGTH}
				placeholder={m.LOGS_SEARCH_PLACEHOLDER}
				aria-label={m.LOGS_SEARCH_LABEL}
				className="h-8 pl-7 pr-7 text-xs"
				onChange={(e) => {
					const value = e.target.value;
					setText(value);
					if (timer.current) clearTimeout(timer.current);
					timer.current = setTimeout(() => commit(value), COMMIT_AFTER_MS);
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") {
						e.preventDefault();
						commit(text);
					}
				}}
			/>
			{text ? (
				<button
					type="button"
					className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-sm p-0.5 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200"
					aria-label={m.LOGS_SEARCH_CLEAR}
					onClick={() => {
						setText("");
						commit("");
					}}
				>
					<X className="h-3.5 w-3.5" aria-hidden />
				</button>
			) : null}
		</div>
	);
}

/** SHIELD: the logs are narrowed to one trace or span (a link from a trace): say so, and offer to widen. */
export function LogTraceScope() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);
	const traceIds = filter.selectedConfig?.traceIds || [];
	const spanIds = filter.selectedConfig?.spanIds || [];
	if (!traceIds.length && !spanIds.length) return null;
	const label = spanIds.length ? m.LOGS_SCOPE_SPAN(shortId(spanIds[0])) : m.LOGS_SCOPE_TRACE(shortId(traceIds[0]));
	return (
		<span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
			<span className="font-mono" title={[...traceIds, ...spanIds].join(", ")}>
				{label}
			</span>
			<button
				type="button"
				className="rounded-sm p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/50"
				aria-label={m.LOGS_SCOPE_CLEAR}
				onClick={() => updateFilter("selectedConfig", { traceIds: undefined, spanIds: undefined })}
			>
				<X className="h-3.5 w-3.5" aria-hidden />
			</button>
		</span>
	);
}

const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 12)}…` : id);
