"use client";

// SHIELD: trace views — the span-type filters (All, LLM, Database, Messaging,
// HTTP, Functions) and Highlight errors, shared by the timeline and the flame
// graph. Spans left out are dimmed, so the trace keeps its shape.

import getMessage from "@/constants/messages";
import { CATEGORY_COLOR, SPAN_CATEGORIES, type SpanCategory } from "@/lib/traces/span-category";
import type { SpanFilter } from "./flame-graph";

export default function SpanFilterBar({ filter, onChange }: { filter: SpanFilter; onChange: (f: SpanFilter) => void }) {
	const m = getMessage();
	const options: (SpanCategory | "all")[] = ["all", ...SPAN_CATEGORIES];
	return (
		<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
			<div role="group" aria-label={m.TRACE_SPAN_FILTER_LABEL} className="inline-flex flex-wrap rounded-md border border-stone-200 dark:border-stone-700">
				{options.map((c) => (
					<button
						key={c}
						type="button"
						aria-pressed={filter.category === c}
						onClick={() => onChange({ ...filter, category: c })}
						className={`inline-flex items-center gap-1.5 px-2 py-1 text-[11px] font-medium first:rounded-l-md last:rounded-r-md ${
							filter.category === c ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
						}`}
					>
						{c !== "all" ? <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: CATEGORY_COLOR[c] }} /> : null}
						{m.TRACE_SPAN_CATEGORY[c]}
					</button>
				))}
			</div>
			<label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-stone-600 dark:text-stone-300">
				<input type="checkbox" checked={filter.errorsOnly} onChange={(e) => onChange({ ...filter, errorsOnly: e.target.checked })} className="h-3.5 w-3.5 accent-rose-600" />
				{m.TRACE_HIGHLIGHT_ERRORS}
			</label>
		</div>
	);
}
