"use client";

// SHIELD: more panel types — the two panels that are not engine queries:
// text (markdown, sanitized: raw HTML is dropped, images are not shown and
// links may only be http, https or mailto) and the logs and traces lists,
// read through the existing Engineering routes with the dashboard's window.
// A list's refusal (402/403) is the panel's own state, like a query panel's.

import { useCallback, useEffect, useMemo, useState } from "react";
import Markdown, { type Components } from "react-markdown";
import getMessage from "@/constants/messages";
import type { Panel } from "@/lib/query-dashboards/definition";
import { LIST_ENDPOINTS, listRequest, listRows, safeMarkdownUrl, type ListRow } from "@/lib/query-dashboards/list";
import type { RequestQueue } from "@/lib/query-dashboards/loading";
import { windowOf, type RangeId } from "@/lib/query-dashboards/time";


const MD_COMPONENTS: Components = {
	a: ({ href, children }) =>
		href ? (
			<a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-brand-secondary underline underline-offset-2">
				{children}
			</a>
		) : (
			<span>{children}</span>
		),
	h1: ({ children }) => <h4 className="mb-1 text-base font-semibold text-text-primary">{children}</h4>,
	h2: ({ children }) => <h5 className="mb-1 text-sm font-semibold text-text-primary">{children}</h5>,
	h3: ({ children }) => <h6 className="mb-1 text-sm font-medium text-text-primary">{children}</h6>,
	p: ({ children }) => <p className="mb-2 text-sm text-text-secondary">{children}</p>,
	ul: ({ children }) => <ul className="mb-2 list-disc pl-5 text-sm text-text-secondary">{children}</ul>,
	ol: ({ children }) => <ol className="mb-2 list-decimal pl-5 text-sm text-text-secondary">{children}</ol>,
	code: ({ children }) => <code className="rounded bg-bg-secondary px-1 font-mono text-xs">{children}</code>,
	pre: ({ children }) => <pre className="mb-2 overflow-x-auto rounded-md bg-bg-secondary p-2 text-xs">{children}</pre>,
	blockquote: ({ children }) => <blockquote className="mb-2 border-l-2 border-border-primary pl-3 text-sm text-tertiary">{children}</blockquote>,
};

export function TextPanel({ panel }: { panel: Panel }) {
	const m = getMessage();
	if (!panel.markdown?.trim()) return <p className="flex h-full items-center justify-center text-sm text-tertiary">{m.QD_TEXT_EMPTY}</p>;
	return (
		<div className="h-full overflow-y-auto">
			<Markdown skipHtml disallowedElements={["img"]} unwrapDisallowed urlTransform={safeMarkdownUrl} components={MD_COMPONENTS}>
				{panel.markdown}
			</Markdown>
		</div>
	);
}

type ListState = { status: "loading" } | { status: "ready"; rows: ListRow[] } | { status: "refused"; message: string } | { status: "error"; message: string };

export function ListPanel({ panel, range, refreshKey, queue }: { panel: Panel; range: RangeId; refreshKey: number; queue: RequestQueue }) {
	const m = getMessage();
	const kind = panel.viz === "traces" ? "traces" : "logs";
	const [state, setState] = useState<ListState>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	const body = useMemo(() => {
		const w = windowOf(range, Date.now());
		return JSON.stringify(listRequest(kind, panel.list ?? { service: "", search: "", severities: [], status: "any", limit: 20 }, { start: w.start * 1000, end: w.end * 1000 }));
		// refreshKey and attempt move the window forward.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [kind, JSON.stringify(panel.list), range, refreshKey, attempt]);

	useEffect(() => {
		const controller = new AbortController();
		setState({ status: "loading" });
		queue
			.run(() => fetch(LIST_ENDPOINTS[kind], { method: "POST", headers: { "content-type": "application/json" }, body, signal: controller.signal }), controller.signal)
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (controller.signal.aborted) return;
				if (res.status === 402 || res.status === 403) return setState({ status: "refused", message: typeof json?.err === "string" ? json.err : m.QD_NO_ACCESS });
				if (!res.ok || json?.err) return setState({ status: "error", message: typeof json?.err === "string" ? json.err : m.QD_PANEL_FAILED });
				setState({ status: "ready", rows: listRows(kind, json.records) });
			})
			.catch((err) => {
				if ((err as Error)?.name !== "AbortError" && !controller.signal.aborted) setState({ status: "error", message: m.QD_PANEL_FAILED });
			});
		return () => controller.abort();
	}, [body, kind, queue, m.QD_NO_ACCESS, m.QD_PANEL_FAILED]);

	const retry = useCallback(() => setAttempt((a) => a + 1), []);

	if (state.status === "loading") {
		return (
			<div role="status" aria-live="polite" className="h-full w-full animate-pulse rounded-md bg-bg-secondary">
				<span className="sr-only">{m.QD_PANEL_LOADING}</span>
			</div>
		);
	}
	if (state.status === "refused" || state.status === "error") {
		return (
			<div role="alert" className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
				<p className="text-sm font-medium text-text-secondary">{state.status === "refused" ? m.QD_NO_ACCESS : m.QD_PANEL_FAILED}</p>
				<p className="text-xs text-tertiary">{state.message}</p>
				{state.status === "error" ? (
					<button type="button" onClick={retry} className="text-xs font-semibold text-brand-secondary underline-offset-2 hover:underline">
						{m.QD_RETRY}
					</button>
				) : null}
			</div>
		);
	}
	if (!state.rows.length) return <p className="flex h-full items-center justify-center text-sm text-tertiary">{kind === "logs" ? m.QD_LIST_NO_LOGS : m.QD_LIST_NO_TRACES}</p>;
	return (
		<ul className="h-full divide-y divide-border-secondary overflow-y-auto text-xs" aria-label={panel.title || m.QD_PANEL_UNTITLED}>
			{state.rows.map((r) => (
				<li key={r.key} className="grid grid-cols-[auto_auto_1fr_auto] items-baseline gap-2 py-1">
					<time className="whitespace-nowrap text-tertiary tabular-nums" dateTime={r.at}>
						{r.at ? new Date(r.at).toLocaleTimeString() : "—"}
					</time>
					<span className="max-w-[8rem] truncate text-tertiary" title={r.service}>
						{r.service}
					</span>
					<span className={`truncate font-mono ${r.tone === "error" ? "text-error-primary" : r.tone === "warning" ? "text-warning-primary" : "text-text-primary"}`} title={r.primary}>
						{r.primary}
					</span>
					<span className="whitespace-nowrap text-tertiary tabular-nums">{r.secondary}</span>
				</li>
			))}
		</ul>
	);
}
