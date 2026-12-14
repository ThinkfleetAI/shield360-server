"use client";

// SHIELD: unified explore — the one screen for logs and spans. A source
// switch (Logs | Spans | Both) over the same time range, filter bar and app
// scope: Logs and Spans are the log and trace explorers as they were (their
// facets, histogram, list and side panel), Both interleaves the two by time
// (explore-both.tsx). The first visit explains, in a few words, what a span,
// a trace and a log are.
//
// Engineering's menu gives the screen its other views as hub tabs (funnels,
// compare, exceptions, metrics, query; constants/workspace-menus.tsx);
// Security's copy is the explorer alone (workspace isolation: those tabs are
// Engineering's pages).

import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Info, Telescope, X } from "lucide-react";
import getMessage from "@/constants/messages";
import SignalPage from "@/components/(playground)/observability/signal-page";
import { getSignalConfig } from "@/components/(playground)/observability/registry";
import LogExplorer from "@/components/(playground)/logs/log-explorer";
import TraceExplorer from "@/components/(playground)/traces/trace-explorer";
import {
	EXPLORE_SOURCE_PARAM,
	EXPLORE_SOURCES,
	EXPLORE_SPAN_VIEWS,
	EXPLORE_VIEW_PARAM,
	parseExploreSource,
	parseExploreSpanView,
	type ExploreSource,
	type ExploreSpanView,
} from "@/lib/platform/explore/links";
import ExploreBoth from "./explore-both";

/** The browser key that remembers the explainer was read (a convenience; it shows again without storage). */
export const EXPLORE_EXPLAINER_KEY = "shield360.explore.explainer.v1";

function readSeen(): boolean {
	try {
		return window.localStorage.getItem(EXPLORE_EXPLAINER_KEY) === "1";
	} catch {
		return false;
	}
}

function writeSeen() {
	try {
		window.localStorage.setItem(EXPLORE_EXPLAINER_KEY, "1");
	} catch {
		// Storage blocked: the explainer just shows again next time.
	}
}

const SEGMENT = "px-2.5 py-1 text-xs font-medium transition first:rounded-l-md last:rounded-r-md";
const SEGMENT_ON = "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900";
const SEGMENT_OFF = "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800";

export function ExploreExplainer({ onDismiss }: { onDismiss: () => void }) {
	const m = getMessage();
	return (
		<section aria-label={m.EXPLORE_EXPLAINER_TITLE} className="flex items-start gap-3 border-b border-sky-200 bg-sky-50 px-4 py-3 text-xs text-sky-950 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
			<Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
			<div className="min-w-0 flex-1">
				<h2 className="mb-1 text-sm font-semibold">{m.EXPLORE_EXPLAINER_TITLE}</h2>
				<ul className="flex flex-col gap-1">
					<li>{m.EXPLORE_EXPLAINER_SPAN}</li>
					<li>{m.EXPLORE_EXPLAINER_TRACE}</li>
					<li>{m.EXPLORE_EXPLAINER_LOG}</li>
				</ul>
			</div>
			<button type="button" onClick={onDismiss} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-sky-300 px-2 py-1 font-medium hover:bg-sky-100 dark:border-sky-800 dark:hover:bg-sky-900">
				<X className="h-3.5 w-3.5" aria-hidden />
				{m.EXPLORE_EXPLAINER_DISMISS}
			</button>
		</section>
	);
}

export default function ExplorePage({ basePath }: { basePath: string }) {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const source = parseExploreSource(searchParams.get(EXPLORE_SOURCE_PARAM));
	const view = parseExploreSpanView(searchParams.get(EXPLORE_VIEW_PARAM));
	const [explainer, setExplainer] = useState(false);
	useEffect(() => setExplainer(!readSeen()), []);

	const go = (next: { source?: ExploreSource; view?: ExploreSpanView }) => {
		const params = new URLSearchParams(searchParams.toString());
		const nextSource = next.source ?? source;
		params.set(EXPLORE_SOURCE_PARAM, nextSource);
		if (nextSource === "spans") params.set(EXPLORE_VIEW_PARAM, next.view ?? view);
		else params.delete(EXPLORE_VIEW_PARAM);
		// The open row belongs to the list it was opened from.
		params.delete("selected");
		params.delete("traceId");
		router.replace(`${pathname || basePath}?${params.toString()}`, { scroll: false });
	};

	const dismiss = () => {
		writeSeen();
		setExplainer(false);
	};

	const config = getSignalConfig(source === "spans" ? view : "logs");
	const actions = (
		<div className="flex flex-wrap items-center gap-2">
			<div role="group" aria-label={m.EXPLORE_SOURCE_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
				{EXPLORE_SOURCES.map((value) => (
					<button key={value} type="button" aria-pressed={source === value} title={m.EXPLORE_SOURCE_HINTS[value]} onClick={() => go({ source: value })} className={`${SEGMENT} ${source === value ? SEGMENT_ON : SEGMENT_OFF}`}>
						{m.EXPLORE_SOURCE_NAMES[value]}
					</button>
				))}
			</div>
			{source === "spans" ? (
				<div role="group" aria-label={m.EXPLORE_VIEW_LABEL} className="inline-flex rounded-md border border-stone-200 dark:border-stone-700">
					{EXPLORE_SPAN_VIEWS.map((value) => (
						<button key={value} type="button" aria-pressed={view === value} onClick={() => go({ view: value })} className={`${SEGMENT} ${view === value ? SEGMENT_ON : SEGMENT_OFF}`}>
							{m.EXPLORE_VIEW_NAMES[value]}
						</button>
					))}
				</div>
			) : null}
			{!explainer ? (
				<button type="button" onClick={() => setExplainer(true)} className="inline-flex items-center gap-1 text-xs text-stone-500 hover:underline dark:text-stone-400">
					<Info className="h-3.5 w-3.5" aria-hidden />
					{m.EXPLORE_EXPLAINER_SHOW}
				</button>
			) : null}
		</div>
	);

	return (
		<SignalPage
			config={{ ...config, icon: Telescope }}
			path={basePath}
			title={m.EXPLORE_TITLE}
			description={m.EXPLORE_PURPOSE}
			actions={actions}
			toolbar={explainer ? <ExploreExplainer onDismiss={dismiss} /> : null}
		>
			{source === "logs" ? <LogExplorer key="logs" /> : source === "spans" ? <TraceExplorer key={view} signal={view} /> : <ExploreBoth key="both" />}
		</SignalPage>
	);
}
