"use client";

/**
 * The AI analyst's weekly briefing for this environment, on the Executive
 * page: what changed this week and why it matters, written from the week's
 * figures. "Write now" for a role that may triage (at most every ten
 * minutes). Hidden for a role that may not read the analyst's findings.
 */

import { useState } from "react";
import { Loader2, Newspaper, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { NarrativeView } from "@/lib/platform/analyst/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi, useAlertsData } from "../alerts/parts";
import { FindingSummary } from "./finding-body";

export default function WeeklyBriefingCard() {
	const m = getMessage();
	const [load, reload, update] = useAlertsData<NarrativeView>("/api/analyst/narrative");
	const [busy, setBusy] = useState(false);
	if (load.state === "forbidden") return null;

	const run = async () => {
		setBusy(true);
		try {
			const view = await alertsApi<NarrativeView>("/api/analyst/narrative", { method: "POST", body: JSON.stringify({}) });
			update(() => view);
			toast.success(m.ANALYST_NARRATIVE_WRITTEN);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_REQUEST_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const view = load.state === "ready" ? load.data : null;
	const finding = view?.finding ?? null;
	const coolingDown = !!view?.nextManualRunAt && new Date(view.nextManualRunAt).getTime() > Date.now();
	const narrative = finding?.evidence.narrative;

	return (
		<section aria-labelledby="weekly-briefing-title" className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="mb-2 flex flex-wrap items-start justify-between gap-2">
				<div className="flex items-center gap-2">
					<Newspaper className="h-4 w-4 text-stone-500 dark:text-stone-400" aria-hidden />
					<h2 id="weekly-briefing-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{finding ? finding.title : m.ANALYST_NARRATIVE_CARD_TITLE}
					</h2>
				</div>
				{view?.canManage ? (
					<DemoReadOnly>
						<Button size="sm" variant="outline" onClick={run} disabled={busy || coolingDown || view.running}>
							{busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
							{busy ? m.ANALYST_NARRATIVE_RUN_BUSY : m.ANALYST_NARRATIVE_RUN_NOW}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>
			{load.state === "loading" ? (
				<p className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
					<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
					{m.ALERTS_LOADING}
				</p>
			) : load.state === "error" ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">
					{load.message}{" "}
					<button type="button" className="underline" onClick={reload}>
						{m.ALERTS_RETRY}
					</button>
				</p>
			) : !finding ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.ANALYST_NARRATIVE_CARD_EMPTY}</p>
			) : (
				<div className="space-y-2">
					<FindingSummary markdown={finding.summary} />
					<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-stone-400">
						<span>
							{narrative ? m.ANALYST_NARRATIVE_SOURCE_NOTE(narrative.source) : null}
							{view?.canManage && coolingDown && view.nextManualRunAt ? ` ${m.ANALYST_NARRATIVE_NEXT_RUN(formatDateTime(view.nextManualRunAt))}` : null}
						</span>
						{/* SHIELD: workspace isolation — Findings is Security's page; the briefing above is the whole of it here. */}
					</div>
				</div>
			)}
		</section>
	);
}
