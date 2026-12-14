"use client";

/**
 * SHIELD: Compliance → Controls — findings at a glance and suggested findings.
 *
 * Open and overdue findings in this environment, linked to Compliance →
 * Findings. For those who may raise findings, the controls whose latest
 * recorded day is a gap or whose attested review is overdue, each with a
 * one-click "Raise finding" that opens the form pre-filled. Nothing is raised
 * until a person does it, and a control a finding already covers is not
 * suggested again.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, Lightbulb } from "lucide-react";
import { Button } from "@/components/ui/button";
import { RaiseFindingDialog, type RaisePrefill } from "@/components/(playground)/compliance/finding-form";
import getMessage from "@/constants/messages";
import type { FindingSuggestion, FindingsSummary } from "@/lib/platform/governance/findings/types";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";

type ListData = { summary: FindingsSummary; canManage: boolean };
type SuggestionData = { framework: string; suggestions: FindingSuggestion[] };

const dueDay = (value: string) => formatDateTime(`${value}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" } as Intl.DateTimeFormatOptions);

/** How many suggestions show before "show all". */
const SHOWN = 5;

export default function FindingSuggestions({ framework, frameworkName, reloadKey }: { framework: string; frameworkName: string; reloadKey: string }) {
	const m = getMessage();
	const listFetch = useFetchWrapper<ListData>();
	const suggestionFetch = useFetchWrapper<SuggestionData>();
	const [prefill, setPrefill] = useState<RaisePrefill | null>(null);
	const [showAll, setShowAll] = useState(false);

	const loadList = useCallback(() => {
		listFetch.fireRequest({ requestType: "GET", url: "/api/governance/findings", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		listFetch.reset();
		suggestionFetch.reset();
		loadList();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [loadList, reloadKey]);

	const list = listFetch.data as ListData | null;
	const canManage = !!list?.canManage;
	const loadSuggestions = useCallback(() => {
		if (!canManage || !framework) return;
		suggestionFetch.fireRequest({ requestType: "GET", url: `/api/governance/findings/suggestions?framework=${encodeURIComponent(framework)}`, responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [canManage, framework]);
	useEffect(() => loadSuggestions(), [loadSuggestions, reloadKey]);

	const data = suggestionFetch.data as SuggestionData | null;
	const suggestions = useMemo(() => (data && data.framework === framework ? data.suggestions : null), [data, framework]);
	const frameworks = useMemo(() => [{ id: framework, name: frameworkName }], [framework, frameworkName]);

	// Findings cannot be read (no permission, or not yet): say nothing rather than an error on the Controls page.
	if (!list) return null;
	const s = list.summary;
	const shown = suggestions ? (showAll ? suggestions : suggestions.slice(0, SHOWN)) : [];

	return (
		<section className="flex flex-col gap-2 rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900" data-testid="finding-suggestions">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.FINDINGS_ON_CONTROLS_TITLE}</span>
				<div className="flex flex-wrap items-center gap-3 text-xs">
					<Link href="/compliance/findings" className="text-sky-700 hover:underline dark:text-sky-400">
						{m.FINDINGS_ON_CONTROLS_OPEN(s.open)}
					</Link>
					{s.overdue ? (
						<Link href="/compliance/findings?overdue=1" className="inline-flex items-center gap-1 font-medium text-red-700 hover:underline dark:text-red-400">
							<AlertTriangle className="h-3.5 w-3.5" />
							{m.FINDINGS_ON_CONTROLS_OVERDUE(s.overdue)}
						</Link>
					) : null}
					{s.reviewDue ? <span className="text-amber-700 dark:text-amber-400">{m.FINDINGS_ON_CONTROLS_REVIEW_DUE(s.reviewDue)}</span> : null}
				</div>
			</div>
			{!canManage ? null : suggestionFetch.error && !suggestions ? (
				<div className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-300">
					<span>{m.FINDING_SUGGESTIONS_FAILED}</span>
					<Button size="sm" variant="outline" className="h-7" onClick={loadSuggestions}>
						{m.CONTROLS_RETRY}
					</Button>
				</div>
			) : !suggestions ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.FINDING_SUGGESTIONS_LOADING}</p>
			) : !suggestions.length ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.FINDING_SUGGESTIONS_EMPTY}</p>
			) : (
				<div className="flex flex-col gap-1">
					<p className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
						<Lightbulb className="h-3.5 w-3.5" />
						{m.FINDING_SUGGESTIONS_INTRO(suggestions.length)}
					</p>
					<ul>
						{shown.map((sg) => (
							<li key={sg.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-stone-100 py-1.5 last:border-0 dark:border-stone-800/60">
								<span className="w-20 shrink-0 font-mono text-xs text-stone-500 dark:text-stone-400">{sg.controlId}</span>
								<span className="min-w-0 flex-1 text-sm text-stone-800 dark:text-stone-200">{sg.controlTitle}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{sg.source === "control_gap" ? m.FINDING_SUGGESTION_GAP_SINCE(dueDay(sg.since)) : m.FINDING_SUGGESTION_ATTESTATION_SINCE(dueDay(sg.since))}
								</span>
								<DemoReadOnly>
									<Button size="sm" variant="outline" className="h-7" onClick={() => setPrefill({ ...sg.prefill, controlTitle: sg.controlTitle })}>
										{m.FINDING_RAISE}
									</Button>
								</DemoReadOnly>
							</li>
						))}
					</ul>
					{suggestions.length > SHOWN ? (
						<Button size="sm" variant="ghost" className="h-7 w-fit text-xs" onClick={() => setShowAll((v) => !v)}>
							{showAll ? m.FINDING_SUGGESTIONS_FEWER : m.FINDING_SUGGESTIONS_ALL(suggestions.length)}
						</Button>
					) : null}
				</div>
			)}
			<RaiseFindingDialog
				open={!!prefill}
				prefill={prefill}
				frameworks={frameworks}
				defaultFramework={framework}
				onClose={() => setPrefill(null)}
				onRaised={() => {
					setPrefill(null);
					loadList();
					loadSuggestions();
				}}
			/>
		</section>
	);
}
