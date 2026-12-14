"use client";

// SHIELD: detail side panel — the panel's tabs for a log line and for a span
// (a trace row opens its root span). Attribute and resource values carry the
// filter bar's +/-; the trace tab shows the trace's spans as a short
// waterfall, read when the tab opens.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import getMessage from "@/constants/messages";
import FilterableValue from "@/components/(playground)/filter-bar/filterable-value";
import type { FilterScope } from "@/lib/platform/filter-query/model";
import { ensureTraceRowShape } from "@/helpers/client/trace";
// SHIELD: request correlation — a log line written during an Edge request links back to it.
import Link from "next/link";
import { EDGE_REQUEST_ID_ATTRIBUTE, edgeRequestTraceHref } from "@/lib/platform/logs/links";
import type { WorkspaceHref } from "@/lib/workspaces/routes";
import type { DetailPanelTab } from "./detail-side-panel";

/** Spans the preview lists before pointing to the full page. */
export const TRACE_PREVIEW_SPANS = 40;

type Attrs = Record<string, unknown>;

function asAttrs(value: unknown): Attrs {
	if (!value) return {};
	if (typeof value === "string") {
		try {
			const parsed = JSON.parse(value);
			return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
		} catch {
			return {};
		}
	}
	return typeof value === "object" && !Array.isArray(value) ? (value as Attrs) : {};
}

const text = (value: unknown) => (value === null || value === undefined ? "" : typeof value === "string" ? value : typeof value === "object" ? JSON.stringify(value) : String(value));

export function AttributeTable({ attrs, scope }: { attrs: Attrs; scope: FilterScope }) {
	const m = getMessage();
	const entries = Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b));
	if (!entries.length) return <p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.DETAIL_PANEL_EMPTY_ATTRIBUTES}</p>;
	return (
		<dl className="divide-y divide-stone-100 text-xs dark:divide-stone-800">
			{entries.map(([key, value]) => (
				<div key={key} className="grid grid-cols-1 gap-1 py-1.5 sm:grid-cols-[minmax(8rem,14rem)_1fr]">
					<dt className="break-all font-mono text-stone-500 dark:text-stone-400">{key}</dt>
					<dd className="min-w-0 font-mono text-stone-900 dark:text-stone-100">
						<FilterableValue scope={scope} fieldKey={key} value={text(value)} />
					</dd>
				</div>
			))}
		</dl>
	);
}

function Facts({ rows }: { rows: { label: string; value: ReactNode }[] }) {
	return (
		<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
			{rows.map((r) => (
				<div key={r.label} className="contents">
					<dt className="text-stone-500 dark:text-stone-400">{r.label}</dt>
					<dd className="min-w-0 font-mono text-stone-900 dark:text-stone-100">{r.value}</dd>
				</div>
			))}
		</dl>
	);
}

type PreviewSpan = { SpanId: string; SpanName: string; ServiceName?: string; Duration: number; Timestamp?: string; StatusCode?: string; children?: PreviewSpan[] };

function flatten(root: PreviewSpan | undefined, depth = 0, out: { span: PreviewSpan; depth: number }[] = []) {
	if (!root?.SpanId) return out;
	out.push({ span: root, depth });
	for (const child of root.children || []) flatten(child, depth + 1, out);
	return out;
}

/** The trace's spans as a short waterfall, read when shown. */
export function TracePreview({ spanId, traceId, activeSpanId, limit = TRACE_PREVIEW_SPANS }: { spanId: string; traceId?: string | null; activeSpanId?: string | null; /** SHIELD: unified explore — how many spans to draw before pointing to the full page. */ limit?: number }) {
	const m = getMessage();
	const [state, setState] = useState<{ status: "loading" | "ready" | "error"; root?: PreviewSpan }>({ status: "loading" });
	useEffect(() => {
		const controller = new AbortController();
		setState({ status: "loading" });
		const qs = traceId ? `?traceId=${encodeURIComponent(traceId)}` : "";
		fetch(`/api/telemetry/request/span/${encodeURIComponent(spanId)}/heirarchy${qs}`, { signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(String(json?.err || res.status));
				setState({ status: "ready", root: json.record });
			})
			.catch(() => {
				if (!controller.signal.aborted) setState({ status: "error" });
			});
		return () => controller.abort();
	}, [spanId, traceId]);
	const spans = useMemo(() => flatten(state.root), [state.root]);
	if (state.status === "loading") return <p role="status" className="text-xs text-stone-500">{m.DETAIL_PANEL_TRACE_LOADING}</p>;
	if (state.status === "error") return <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{m.DETAIL_PANEL_TRACE_FAILED}</p>;
	if (!spans.length) return <p className="text-xs text-stone-500">{m.DETAIL_PANEL_TRACE_EMPTY}</p>;
	const start = Math.min(...spans.map(({ span }) => (span.Timestamp ? new Date(span.Timestamp).getTime() : Infinity)).filter(Number.isFinite));
	const end = Math.max(...spans.map(({ span }) => (span.Timestamp ? new Date(span.Timestamp).getTime() + Number(span.Duration || 0) / 1e6 : -Infinity)).filter(Number.isFinite));
	const total = Number.isFinite(start) && Number.isFinite(end) && end > start ? end - start : 0;
	return (
		<div className="flex flex-col gap-0.5" aria-label={m.DETAIL_PANEL_TRACE_PREVIEW}>
			{spans.slice(0, limit).map(({ span, depth }) => {
				const at = span.Timestamp ? new Date(span.Timestamp).getTime() : start;
				const left = total ? ((at - start) / total) * 100 : 0;
				const width = total ? Math.max(1, (Number(span.Duration || 0) / 1e6 / total) * 100) : 100;
				const error = /error/i.test(span.StatusCode || "");
				return (
					<div key={span.SpanId} className={`grid grid-cols-[minmax(0,14rem)_1fr] items-center gap-2 text-[11px] ${span.SpanId === activeSpanId ? "font-semibold" : ""}`}>
						<span className="truncate text-stone-700 dark:text-stone-200" style={{ paddingLeft: `${Math.min(depth, 8) * 0.5}rem` }} title={`${span.ServiceName || ""} ${span.SpanName}`}>
							{span.SpanName}
						</span>
						<span className="relative h-2 rounded-sm bg-stone-100 dark:bg-stone-800">
							<span className={`absolute inset-y-0 rounded-sm ${error ? "bg-rose-500" : "bg-sky-500"}`} style={{ left: `${Math.min(left, 99)}%`, width: `${Math.min(width, 100 - Math.min(left, 99))}%` }} />
						</span>
					</div>
				);
			})}
			{spans.length > limit ? <p className="mt-1 text-[11px] text-stone-500">{m.DETAIL_PANEL_TRACE_MORE(spans.length - limit)}</p> : null}
		</div>
	);
}

function TraceContext({ traceId, spanId, parentSpanId }: { traceId?: string; spanId?: string; parentSpanId?: string }) {
	const m = getMessage();
	if (!traceId) return <p className="py-3 text-xs text-stone-500 dark:text-stone-400">{m.DETAIL_PANEL_NO_TRACE}</p>;
	return (
		<div className="flex flex-col gap-3 py-2">
			<Facts
				rows={[
					{ label: m.DETAIL_PANEL_TRACE_ID, value: <FilterableValue scope="field" fieldKey="trace_id" value={traceId} /> },
					...(spanId ? [{ label: m.DETAIL_PANEL_SPAN_ID, value: <FilterableValue scope="field" fieldKey="span_id" value={spanId} /> }] : []),
					...(parentSpanId ? [{ label: m.DETAIL_PANEL_PARENT_SPAN_ID, value: parentSpanId }] : []),
				]}
			/>
			{spanId ? (
				<section>
					<h3 className="mb-1 text-xs font-medium text-stone-600 dark:text-stone-300">{m.DETAIL_PANEL_TRACE_PREVIEW}</h3>
					<TracePreview spanId={spanId} traceId={traceId} activeSpanId={spanId} />
				</section>
			) : null}
		</div>
	);
}

/** The tabs for one log line (a row of the logs list: the full record). */
export function logPanelTabs(row: Record<string, unknown>, ownPage?: WorkspaceHref): DetailPanelTab[] {
	const m = getMessage();
	const body = text(row.Body);
	const edgeRequestId = text(asAttrs(row.LogAttributes)[EDGE_REQUEST_ID_ATTRIBUTE]);
	// The Edge request's trace explorer, only where this workspace owns it (ownPage, workspace isolation).
	const edgeHref = ownPage ? ((h) => (h ? ownPage(h) : null))(edgeRequestTraceHref({ requestId: edgeRequestId, around: text(row.Timestamp) || null })) : null;
	return [
		{
			id: "body",
			label: m.DETAIL_PANEL_TAB_BODY,
			content: (
				<div className="flex flex-col gap-3 py-2">
					<Facts
						rows={[
							{ label: m.DETAIL_PANEL_TIME, value: text(row.Timestamp) },
							{ label: m.DETAIL_PANEL_SEVERITY, value: <FilterableValue scope="field" fieldKey="severity" value={text(row.SeverityText)} /> },
							{ label: m.DETAIL_PANEL_SERVICE, value: <FilterableValue scope="field" fieldKey="service" value={text(row.ServiceName)} /> },
							...(edgeHref
								? [
										{
											label: m.LOGS_EDGE_REQUEST,
											value: (
												<Link href={edgeHref} title={m.LOGS_EDGE_REQUEST_OPEN} className="font-mono text-brand-secondary hover:underline">
													{edgeRequestId}
												</Link>
											),
										},
									]
								: []),
						]}
					/>
					{body ? (
						<pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm border border-stone-200 bg-stone-50 p-2 font-mono text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-100">{body}</pre>
					) : (
						<p className="text-xs text-stone-500">{m.DETAIL_PANEL_EMPTY_BODY}</p>
					)}
				</div>
			),
		},
		{ id: "attributes", label: m.DETAIL_PANEL_TAB_ATTRIBUTES, content: <AttributeTable attrs={asAttrs(row.LogAttributes)} scope="attribute" /> },
		{ id: "context", label: m.DETAIL_PANEL_TAB_CONTEXT, content: <TraceContext traceId={text(row.TraceId) || undefined} spanId={text(row.SpanId) || undefined} /> },
		{ id: "resource", label: m.DETAIL_PANEL_TAB_RESOURCE, content: <AttributeTable attrs={asAttrs(row.ResourceAttributes)} scope="resource" /> },
	];
}

/** The full span for a list row: the list keeps only what it shows. */
export function useSpanRecord(spanId: string | null, traceId?: string | null) {
	const [state, setState] = useState<{ status: "idle" | "loading" | "ready" | "error"; record: Record<string, unknown> | null }>({ status: "idle", record: null });
	useEffect(() => {
		if (!spanId) {
			setState({ status: "idle", record: null });
			return;
		}
		const controller = new AbortController();
		setState({ status: "loading", record: null });
		const qs = traceId ? `?traceId=${encodeURIComponent(traceId)}` : "";
		fetch(`/api/telemetry/request/span/${encodeURIComponent(spanId)}${qs}`, { signal: controller.signal })
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err || !json?.record) throw new Error(String(json?.err || res.status));
				setState({ status: "ready", record: ensureTraceRowShape(json.record) as unknown as Record<string, unknown> });
			})
			.catch(() => {
				if (!controller.signal.aborted) setState({ status: "error", record: null });
			});
		return () => controller.abort();
	}, [spanId, traceId]);
	return state;
}

/** The tabs for one span (the full record, ClickHouse column names). */
export function spanPanelTabs(record: Record<string, unknown>): DetailPanelTab[] {
	const m = getMessage();
	const durationMs = Number(record.Duration || 0) / 1e6;
	const statusMessage = text(record.StatusMessage);
	return [
		{
			id: "body",
			label: m.DETAIL_PANEL_TAB_BODY,
			content: (
				<div className="flex flex-col gap-3 py-2">
					<Facts
						rows={[
							{ label: m.DETAIL_PANEL_TIME, value: text(record.Timestamp) },
							{ label: m.DETAIL_PANEL_SERVICE, value: <FilterableValue scope="field" fieldKey="service" value={text(record.ServiceName)} /> },
							{ label: m.DETAIL_PANEL_STATUS, value: <FilterableValue scope="field" fieldKey="status" value={text(record.StatusCode)} /> },
							{ label: m.DETAIL_PANEL_DURATION, value: `${durationMs.toFixed(durationMs < 10 ? 2 : 0)} ms` },
						]}
					/>
					<FilterableValue scope="field" fieldKey="span_name" value={text(record.SpanName)} className="font-mono text-sm text-stone-900 dark:text-stone-100" />
					{statusMessage ? (
						<pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap wrap-break-word rounded-sm border border-stone-200 bg-stone-50 p-2 font-mono text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-100">{statusMessage}</pre>
					) : null}
				</div>
			),
		},
		{ id: "attributes", label: m.DETAIL_PANEL_TAB_ATTRIBUTES, content: <AttributeTable attrs={asAttrs(record.SpanAttributes)} scope="attribute" /> },
		{
			id: "context",
			label: m.DETAIL_PANEL_TAB_CONTEXT,
			content: <TraceContext traceId={text(record.TraceId) || undefined} spanId={text(record.SpanId) || undefined} parentSpanId={text(record.ParentSpanId) || undefined} />,
		},
		{ id: "resource", label: m.DETAIL_PANEL_TAB_RESOURCE, content: <AttributeTable attrs={asAttrs(record.ResourceAttributes)} scope="resource" /> },
	];
}
