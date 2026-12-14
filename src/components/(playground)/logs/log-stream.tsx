"use client";

// SHIELD: log stream — log lines as one continuous stream you scroll through:
// compact monospace lines (time, a severity bar and label, the service, the
// message), a record printed over several lines shown as one entry that
// expands in place, and a click that opens the line's detail. Raw (dense
// lines) is the default; Table lays the same entries out in columns.
//
// Only the entries near the viewport are rendered (heights are measured as
// they render and estimated until then). Reaching either edge asks the stream
// (use-log-stream.ts) for the next page that way; when lines are added above,
// the line the reader was looking at stays where it was. Each edge says when
// it is loading, when it failed (with a retry) and when the window ends.
//
// The idea follows SigNoz's log views; the code is Shield360's own.
//
// SHIELD: log triage — Groups, Patterns and Triage join the same toggle
// (extraViews, from log-modes.tsx); one renders in place of the lines and
// leaves the filter and range as they were.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { groupLogRows, logMillisecondKey, type LogEntry } from "@/lib/platform/logs/group";
import { logSeverityBadgeClass, logSeverityLevel, logSeverityRowAccent } from "@/lib/platform/logs/severity";
import type { LogStreamState, LogStreamRow } from "./use-log-stream";
import type { LogStreamDirection } from "@/lib/platform/logs/stream";
// SHIELD: shared filter bar — the Level and Service headers' quick filters (none outside a list with the bar).
import ColumnQuickFilter from "@/components/(playground)/filter-bar/column-quick-filter";

export type LogStreamView = "raw" | "table";
export const LOG_STREAM_VIEWS: readonly LogStreamView[] = ["raw", "table"];
/** SHIELD: log triage — a view beside Raw and Table (Groups, Patterns, Triage) that renders in place of the lines. */
export type LogStreamExtraView = { id: string; label: string; render: () => ReactNode };

/** Estimated heights (px) of an entry not yet measured. */
const ESTIMATE: Record<LogStreamView, number> = { raw: 22, table: 30 };
/** Rendered beyond the viewport on each side (px). */
const OVERSCAN_PX = 480;
/** How close (px) to an edge the next page is asked for. */
export const LOG_STREAM_EDGE_PX = 240;
/** Rendered when the container has no layout yet. */
const FIRST_RENDER = 60;

type Order = "newest-first" | "oldest-first";

export type LogStreamProps<T extends LogStreamRow> = {
	stream: LogStreamState<T>;
	order: Order;
	/** Where a line opens; a link when given. */
	hrefFor?: (row: T) => string | null;
	/** What a click does when there is no link. */
	onOpen?: (row: T) => void;
	selectedId?: string | null;
	/** The line the stream is about: marked, and scrolled into view once. */
	anchorId?: string | null;
	label: string;
	emptyText?: ReactNode;
	unsupportedText?: string;
	endOlderText: string;
	endNewerText: string;
	toolbar?: ReactNode;
	defaultView?: LogStreamView;
	showService?: boolean;
	/** Height of the scrolling area. */
	heightClass?: string;
	/** SHIELD: log triage — more views in the same toggle, and the view when the parent holds it. */
	extraViews?: readonly LogStreamExtraView[];
	view?: string;
	onViewChange?: (view: string) => void;
};

function timeOf(value: unknown, view: LogStreamView): string {
	const key = logMillisecondKey(value);
	if (!key) return String(value ?? "-");
	return view === "raw" ? key.slice(11) : key;
}

/** The entry (0 to n-1) whose span holds `value`; offsets has n+1 items. */
function lowerBound(offsets: number[], value: number): number {
	let lo = 0;
	let hi = Math.max(0, offsets.length - 2);
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (offsets[mid + 1] <= value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

export default function LogStream<T extends LogStreamRow>({
	stream,
	order,
	hrefFor,
	onOpen,
	selectedId,
	anchorId,
	label,
	emptyText,
	unsupportedText,
	endOlderText,
	endNewerText,
	toolbar,
	defaultView = "raw",
	showService = true,
	heightClass = "h-[60vh] min-h-64",
	extraViews,
	view: heldView,
	onViewChange,
}: LogStreamProps<T>) {
	const m = getMessage();
	const [ownView, setOwnView] = useState<string>(defaultView);
	// SHIELD: log triage — the chosen view; Raw and Table lay out the lines, any other is an extra view.
	const chosen = heldView ?? ownView;
	const extra = extraViews?.find((v) => v.id === chosen) ?? null;
	const view: LogStreamView = chosen === "table" ? "table" : "raw";
	const setView = (next: string) => {
		if (heldView === undefined) setOwnView(next);
		onViewChange?.(next);
	};
	const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
	const containerRef = useRef<HTMLDivElement>(null);
	const heights = useRef(new Map<string, number>());
	const [measured, setMeasured] = useState(0);
	const [viewport, setViewport] = useState({ top: 0, height: 0 });
	// The entry at the top of the view and how far above the view it starts.
	const anchorRef = useRef<{ id: string; delta: number } | null>(null);
	const anchoredOnce = useRef<string | null>(null);

	const entries = useMemo(() => {
		const grouped = groupLogRows(stream.rows);
		return order === "newest-first" ? grouped.reverse() : grouped;
	}, [stream.rows, order]);

	const offsets = useMemo(() => {
		const out = new Array<number>(entries.length + 1);
		out[0] = 0;
		for (let i = 0; i < entries.length; i++) out[i + 1] = out[i] + (heights.current.get(`${view}:${entries[i].id}`) ?? ESTIMATE[view]);
		return out;
		// `measured` stands for the heights map.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [entries, view, measured]);

	let start = 0;
	let end = Math.min(entries.length, FIRST_RENDER);
	if (viewport.height > 0 && entries.length) {
		start = lowerBound(offsets, Math.max(0, viewport.top - OVERSCAN_PX));
		end = Math.min(entries.length, lowerBound(offsets, viewport.top + viewport.height + OVERSCAN_PX) + 1);
	}
	const topDir: LogStreamDirection = order === "newest-first" ? "newer" : "older";
	const bottomDir: LogStreamDirection = order === "newest-first" ? "older" : "newer";

	const checkEdges = useCallback(() => {
		const el = containerRef.current;
		if (!el || el.clientHeight === 0 || stream.status !== "ready") return;
		if (el.scrollTop < LOG_STREAM_EDGE_PX && !stream[topDir].error) stream.load(topDir);
		if (el.scrollHeight - el.scrollTop - el.clientHeight < LOG_STREAM_EDGE_PX && !stream[bottomDir].error) stream.load(bottomDir);
	}, [stream, topDir, bottomDir]);

	const remember = useCallback(() => {
		const el = containerRef.current;
		if (!el || !entries.length) return;
		const i = lowerBound(offsets, el.scrollTop);
		anchorRef.current = { id: entries[i].id, delta: offsets[i] - el.scrollTop };
	}, [entries, offsets]);

	const onScroll = () => {
		const el = containerRef.current;
		if (!el) return;
		setViewport({ top: el.scrollTop, height: el.clientHeight });
		remember();
		checkEdges();
	};

	useEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		const update = () => setViewport({ top: el.scrollTop, height: el.clientHeight });
		update();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(update);
		observer.observe(el);
		return () => observer.disconnect();
		// The lines' container comes back when an extra view is left.
	}, [extra]);

	// Measure what rendered; keep the line in view steady; scroll to the anchor once; ask for more at an edge.
	useLayoutEffect(() => {
		const el = containerRef.current;
		if (!el) return;
		let changed = false;
		el.querySelectorAll<HTMLElement>("[data-log-entry]").forEach((node) => {
			const key = `${view}:${node.dataset.logEntry}`;
			const h = node.offsetHeight;
			if (h > 0 && heights.current.get(key) !== h) {
				heights.current.set(key, h);
				changed = true;
			}
		});
		if (changed) {
			setMeasured((n) => n + 1);
			return;
		}
		if (anchorId && anchoredOnce.current !== anchorId && el.clientHeight > 0) {
			const i = entries.findIndex((e) => e.rows.some((r) => String(r.rowId) === anchorId));
			if (i >= 0) {
				anchoredOnce.current = anchorId;
				el.scrollTop = Math.max(0, offsets[i] - el.clientHeight / 3);
				remember();
				setViewport({ top: el.scrollTop, height: el.clientHeight });
				return;
			}
		}
		const held = anchorRef.current;
		const pinnedTop = order === "newest-first" && el.scrollTop <= 1;
		if (held && !pinnedTop) {
			const i = entries.findIndex((e) => e.id === held.id);
			if (i >= 0) {
				const want = offsets[i] - held.delta;
				if (Math.abs(el.scrollTop - want) > 1) {
					el.scrollTop = want;
					setViewport({ top: el.scrollTop, height: el.clientHeight });
				}
			}
		}
		checkEdges();
	}, [entries, offsets, view, anchorId, order, remember, checkEdges, start, end]);

	const toggle = (id: string) =>
		setExpanded((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});

	// Up and down arrows move between lines.
	const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const target = event.target as HTMLElement;
		const current = target.closest<HTMLElement>("[data-log-entry]");
		if (!current) return;
		const sibling = (event.key === "ArrowDown" ? current.nextElementSibling : current.previousElementSibling) as HTMLElement | null;
		const control = sibling?.querySelector<HTMLElement>("[data-log-open]");
		if (control) {
			event.preventDefault();
			control.focus();
		}
	};

	const edge = (direction: LogStreamDirection) => {
		const state = stream[direction];
		if (stream.status !== "ready" || !stream.rows.length) return null;
		const base = "flex items-center justify-center gap-2 px-2 py-1.5 text-[11px] text-stone-500 dark:text-stone-400";
		if (state.loading) {
			return (
				<div role="status" className={base}>
					<Loader2 className="h-3 w-3 animate-spin" aria-hidden />
					{direction === "older" ? m.LOG_STREAM_LOADING_OLDER : m.LOG_STREAM_LOADING_NEWER}
				</div>
			);
		}
		if (state.error) {
			return (
				<div role="alert" className={`${base} text-rose-700 dark:text-rose-300`}>
					<span>{direction === "older" ? m.LOG_STREAM_OLDER_FAILED : m.LOG_STREAM_NEWER_FAILED}</span>
					<Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => stream.load(direction)}>
						{m.LOG_STREAM_RETRY}
					</Button>
				</div>
			);
		}
		if (state.done) return <div className={base}>{direction === "older" ? endOlderText : endNewerText}</div>;
		return null;
	};

	const renderEntry = (entry: LogEntry<T>, index: number) => {
		const row = entry.head;
		const level = logSeverityLevel(row.SeverityText, row.SeverityNumber);
		const isOpen = expanded.has(entry.id);
		const extra = entry.rows.length - 1;
		const isAnchor = !!anchorId && entry.rows.some((r) => String(r.rowId) === anchorId);
		const isSelected = isAnchor || (!!selectedId && entry.rows.some((r) => String(r.rowId) === selectedId));
		const href = hrefFor ? hrefFor(row) : null;
		const firstLine = entry.body.split("\n", 1)[0];
		const service = String(row.ServiceName || "") || m.LOG_STREAM_UNKNOWN_SERVICE;
		const severity = String(row.SeverityText || level).toUpperCase();
		const message = isOpen ? (
			<span className="block min-w-0 whitespace-pre-wrap wrap-break-word">{entry.body}</span>
		) : (
			<span className="block min-w-0 truncate">{firstLine || "-"}</span>
		);
		const cells =
			view === "raw" ? (
				<>
					<span className="shrink-0 tabular-nums text-stone-500 dark:text-stone-400">{timeOf(row.Timestamp, "raw")}</span>
					<span className={`w-11 shrink-0 font-semibold ${level === "error" || level === "fatal" ? "text-rose-700 dark:text-rose-300" : level === "warn" ? "text-amber-700 dark:text-amber-300" : "text-stone-500 dark:text-stone-400"}`}>{severity.slice(0, 5)}</span>
					{showService ? <span className="hidden max-w-40 shrink-0 truncate text-stone-500 dark:text-stone-400 sm:inline">{service}</span> : null}
					<span className="min-w-0 flex-1 text-stone-900 dark:text-stone-100">{message}</span>
				</>
			) : (
				<>
					<span className="tabular-nums text-stone-500 dark:text-stone-400">{timeOf(row.Timestamp, "table")}</span>
					<span>
						<span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${logSeverityBadgeClass(level)}`}>{severity}</span>
					</span>
					{showService ? <span className="hidden truncate text-stone-500 dark:text-stone-400 sm:block">{service}</span> : null}
					<span className="min-w-0 text-stone-900 dark:text-stone-100">{message}</span>
				</>
			);
		const lineClass =
			view === "raw"
				? "flex min-w-0 flex-1 items-start gap-2 px-2 py-0.5 text-left"
				: `grid min-w-0 flex-1 items-start gap-2 px-2 py-1.5 text-left ${showService ? "grid-cols-[9.5rem_4.5rem_1fr] sm:grid-cols-[11.5rem_4.5rem_9rem_1fr]" : "grid-cols-[9.5rem_4.5rem_1fr] sm:grid-cols-[11.5rem_4.5rem_1fr]"}`;
		const focusRing = "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-500";
		const title = `${String(row.Timestamp ?? "")} ${service}`;
		const control = href ? (
			<Link href={href} data-log-open className={`${lineClass} hover:bg-stone-50 dark:hover:bg-stone-900 ${focusRing}`} title={title}>
				{cells}
			</Link>
		) : onOpen ? (
			<button type="button" data-log-open onClick={() => onOpen(row)} className={`${lineClass} hover:bg-stone-50 dark:hover:bg-stone-900 ${focusRing}`} title={title}>
				{cells}
			</button>
		) : (
			<div data-log-open tabIndex={0} className={`${lineClass} ${focusRing}`} title={title}>
				{cells}
			</div>
		);
		return (
			<article
				key={entry.id}
				data-log-entry={entry.id}
				aria-posinset={index + 1}
				aria-setsize={-1}
				aria-current={isAnchor ? "true" : undefined}
				className={`flex items-start border-b border-stone-100 font-mono text-xs dark:border-stone-800/70 ${logSeverityRowAccent(level).replace("border-l-4", "border-l-2")} ${
					isSelected ? "bg-amber-50 dark:bg-amber-950/40" : ""
				} ${isAnchor ? "font-semibold" : ""}`}
			>
				{control}
				{extra > 0 ? (
					<button
						type="button"
						onClick={() => toggle(entry.id)}
						aria-expanded={isOpen}
						aria-label={isOpen ? m.LOG_STREAM_COLLAPSE : m.LOG_STREAM_EXPAND(extra)}
						className={`m-0.5 inline-flex shrink-0 items-center gap-0.5 rounded-sm px-1 py-0.5 text-[10px] text-stone-500 hover:bg-stone-100 dark:text-stone-400 dark:hover:bg-stone-800 ${focusRing}`}
					>
						{isOpen ? <ChevronDown className="h-3 w-3" aria-hidden /> : <ChevronRight className="h-3 w-3" aria-hidden />}
						{m.LOG_STREAM_MORE_LINES(extra)}
					</button>
				) : null}
			</article>
		);
	};

	const views = [
		...LOG_STREAM_VIEWS.map((v) => ({ id: v as string, label: v === "raw" ? m.LOG_STREAM_VIEW_RAW : m.LOG_STREAM_VIEW_TABLE })),
		...(extraViews || []).map((v) => ({ id: v.id, label: v.label })),
	];
	const viewToggle = (
		<div role="group" aria-label={m.LOG_STREAM_VIEW_LABEL} className="inline-flex flex-wrap rounded-md border border-stone-200 dark:border-stone-700">
			{views.map((v) => {
				const on = extra ? extra.id === v.id : view === v.id;
				return (
					<button
						key={v.id}
						type="button"
						aria-pressed={on}
						data-log-view={v.id}
						onClick={() => setView(v.id)}
						className={`px-2.5 py-1 text-xs font-medium first:rounded-l-md last:rounded-r-md ${
							on ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
						}`}
					>
						{v.label}
					</button>
				);
			})}
		</div>
	);

	let body: ReactNode;
	if (stream.status === "loading") {
		body = (
			<div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-stone-500 dark:text-stone-400">
				<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
				{m.LOG_STREAM_LOADING}
			</div>
		);
	} else if (stream.status === "error") {
		body = (
			<div role="alert" className="m-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
				<span>{stream.error || m.LOG_STREAM_FAILED}</span>
				<Button variant="outline" size="sm" className="h-7" onClick={stream.retry}>
					{m.LOG_STREAM_RETRY}
				</Button>
			</div>
		);
	} else if (stream.status === "unsupported") {
		body = <p className="p-3 text-sm text-stone-500 dark:text-stone-400">{unsupportedText || m.LOG_STREAM_UNSUPPORTED}</p>;
	} else if (!entries.length) {
		body = emptyText ? <div className="p-2">{emptyText}</div> : <p className="p-3 text-sm text-stone-500 dark:text-stone-400">{m.LOG_STREAM_EMPTY}</p>;
	} else {
		body = (
			<>
				{edge(topDir)}
				{view === "table" ? (
					<div className={`sticky top-0 z-10 grid gap-2 border-b border-stone-200 bg-stone-50 px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400 ${showService ? "grid-cols-[9.5rem_4.5rem_1fr] sm:grid-cols-[11.5rem_4.5rem_9rem_1fr]" : "grid-cols-[9.5rem_4.5rem_1fr] sm:grid-cols-[11.5rem_4.5rem_1fr]"}`}>
						<span>{m.LOG_STREAM_COL_TIME}</span>
						<span className="inline-flex items-center">{m.LOG_STREAM_COL_LEVEL}<ColumnQuickFilter scope="field" fieldKey="severity" column={m.LOG_STREAM_COL_LEVEL} /></span>
						{showService ? <span className="hidden items-center sm:inline-flex">{m.LOG_STREAM_COL_SERVICE}<ColumnQuickFilter scope="field" fieldKey="service" column={m.LOG_STREAM_COL_SERVICE} /></span> : null}
						<span>{m.LOG_STREAM_COL_MESSAGE}</span>
					</div>
				) : null}
				<div style={{ height: offsets[start] }} aria-hidden />
				{entries.slice(start, end).map((entry, i) => renderEntry(entry, start + i))}
				<div style={{ height: offsets[entries.length] - offsets[end] }} aria-hidden />
				{edge(bottomDir)}
			</>
		);
	}

	return (
		<div className="flex min-w-0 flex-col gap-2">
			<div className="flex flex-wrap items-center justify-end gap-2">
				{toolbar}
				{viewToggle}
			</div>
			{extra ? (
				<div data-log-extra-view={extra.id} className="min-w-0">
					{extra.render()}
				</div>
			) : (
			<div
				ref={containerRef}
				role="feed"
				aria-label={label}
				aria-busy={stream.status === "loading" || stream.older.loading || stream.newer.loading}
				tabIndex={0}
				onScroll={onScroll}
				onKeyDown={onKeyDown}
				className={`relative min-w-0 overflow-y-auto overflow-x-hidden rounded-md border border-stone-200 bg-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-stone-800 dark:bg-stone-950 ${heightClass}`}
			>
				{body}
			</div>
			)}
		</div>
	);
}
