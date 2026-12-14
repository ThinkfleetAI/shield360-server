"use client";

// SHIELD: trace views — the flame graph. Each span is a bar on the row of its
// depth, placed by when it started and as wide as it ran, over the whole
// trace's window (earliest start to latest end), colored by kind of work
// (span-category.ts). A span the filters leave out is dimmed, not removed, so
// the shape of the trace stays readable; failed spans are outlined in red.
// Selecting a bar opens the span, as in the timeline.

import { useMemo } from "react";
import { useRequest } from "@/components/(playground)/request/request-context";
import getMessage from "@/constants/messages";
import type { TraceHeirarchySpan } from "@/types/trace";
import { CATEGORY_COLOR, isErrorSpan, spanCategory, type SpanCategory } from "@/lib/traces/span-category";

export type SpanFilter = { category: SpanCategory | "all"; errorsOnly: boolean };

export type FlameBar = { span: TraceHeirarchySpan; depth: number; leftPct: number; widthPct: number; category: SpanCategory; error: boolean };

const ROW_PX = 22;
const MAX_DEPTH = 60;

const startMs = (ts?: string) => {
	if (!ts) return null;
	const ms = new Date(ts.endsWith("Z") ? ts : `${ts}Z`).getTime();
	return Number.isNaN(ms) ? null : ms;
};

/** The bars of a span tree, positioned over the trace's window. */
export function flameBars(root: TraceHeirarchySpan): { bars: FlameBar[]; windowMs: number; depth: number } {
	const flat: { span: TraceHeirarchySpan; depth: number }[] = [];
	const walk = (s: TraceHeirarchySpan, d: number) => {
		if (d > MAX_DEPTH) return;
		flat.push({ span: s, depth: d });
		for (const c of s.children || []) walk(c, d + 1);
	};
	walk(root, 0);
	let lo = Infinity;
	let hi = -Infinity;
	for (const { span } of flat) {
		const t = startMs(span.Timestamp);
		if (t == null) continue;
		lo = Math.min(lo, t);
		hi = Math.max(hi, t + span.Duration / 1e6);
	}
	if (!Number.isFinite(lo)) {
		lo = 0;
		hi = 1;
	}
	const windowMs = Math.max(hi - lo, 0.001);
	const bars = flat.map(({ span, depth }) => {
		const t = startMs(span.Timestamp) ?? lo;
		const leftPct = Math.min(100, Math.max(0, ((t - lo) / windowMs) * 100));
		const widthPct = Math.min(100 - leftPct, Math.max(0, ((span.Duration / 1e6) / windowMs) * 100));
		return { span, depth, leftPct, widthPct, category: spanCategory(span), error: isErrorSpan(span) };
	});
	return { bars, windowMs, depth: bars.reduce((n, b) => Math.max(n, b.depth), 0) + 1 };
}

export const matchesFilter = (b: Pick<FlameBar, "category" | "error">, f: SpanFilter) => (f.category === "all" || b.category === f.category) && (!f.errorsOnly || b.error);

const fmt = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : ms >= 1 ? `${ms.toFixed(1)} ms` : `${(ms * 1000).toFixed(0)} µs`);

export default function FlameGraph({ record, filter }: { record: TraceHeirarchySpan; filter: SpanFilter }) {
	const m = getMessage();
	const [request, updateRequest] = useRequest();
	const { bars, windowMs, depth } = useMemo(() => flameBars(record), [record]);
	const ticks = [0, 0.25, 0.5, 0.75, 1];

	return (
		<div className="flex flex-col gap-1 text-xs">
			<div className="relative h-4 border-b border-stone-200 dark:border-stone-700" aria-hidden>
				{ticks.map((t) => (
					<span key={t} className="absolute top-0 -translate-x-1/2 text-[10px] text-stone-500 first:translate-x-0 last:-translate-x-full dark:text-stone-400" style={{ left: `${t * 100}%` }}>
						{fmt(windowMs * t)}
					</span>
				))}
			</div>
			<div role="group" aria-label={m.TRACE_FLAME_LABEL} className="relative" style={{ height: depth * ROW_PX }}>
				{bars.map((b) => {
					const on = matchesFilter(b, filter);
					const selected = request?.spanId === b.span.SpanId;
					const ms = b.span.Duration / 1e6;
					return (
						<button
							key={b.span.SpanId}
							type="button"
							title={`${b.span.SpanName} · ${fmt(ms)}${b.span.ServiceName ? ` · ${b.span.ServiceName}` : ""}${b.error ? ` · ${m.TRACE_SPAN_FAILED}` : ""}`}
							aria-label={`${b.span.SpanName}, ${fmt(ms)}`}
							aria-pressed={selected}
							onClick={() => updateRequest({ spanId: b.span.SpanId })}
							className={`absolute overflow-hidden rounded-xs px-1 text-left text-[11px] leading-[20px] text-white transition-opacity ${on ? "opacity-100" : "opacity-25"} ${
								b.error ? "ring-2 ring-rose-500" : ""
							} ${selected ? "outline-solid outline-2 outline-offset-1 outline-stone-900 dark:outline-stone-100" : ""}`}
							style={{ top: b.depth * ROW_PX, left: `${b.leftPct}%`, width: `max(${b.widthPct}%, 2px)`, height: ROW_PX - 2, background: CATEGORY_COLOR[b.category] }}
						>
							<span className="whitespace-nowrap">
								{b.span.SpanName} <span className="opacity-80">{fmt(ms)}</span>
							</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}
