"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { Chip, MUTED, SECTION_CLASSES, callGateway } from "@/components/(playground)/data-gateway/shared";
import { nodeLabel, nodeTypeLabel } from "@/components/(playground)/data-lineage/labels";
import type { DatasetSuggestion } from "@/lib/platform/datasets/lineage";
import type { Prefill, SuggestionList } from "./shared";

// SHIELD: dataset registry — discovery assist: data sources the lineage saw
// feeding agents and apps that no registered dataset corresponds to. Only a
// suggestion: "Register" opens the form prefilled, and a person decides.

/** A new dataset prefilled from what the lineage saw. */
export function prefillOf(s: DatasetSuggestion): Prefill {
	return {
		name: nodeLabel(s.source).slice(0, 120),
		purpose: s.purpose,
		sourceType: "internal",
		origin: s.reason === "dictionary_table" ? "" : s.source.name.slice(0, 300),
		dictionaryTables: s.reason === "dictionary_table" ? [s.source.name] : [],
		lineageSources: [s.sourceId],
	};
}

export default function Suggestions({ canManage, refreshKey, onRegister }: { canManage: boolean; refreshKey: number; onRegister: (prefill: Prefill) => void }) {
	const m = getMessage();
	const [list, setList] = useState<SuggestionList | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setList(await callGateway<SuggestionList>("/api/data-gateway/datasets/suggestions?period=30d"));
		} catch (e) {
			setFailed((e as Error).message || m.DATASETS_SUGGESTIONS_FAILED);
		}
	}, [m.DATASETS_SUGGESTIONS_FAILED]);

	useEffect(() => {
		load();
	}, [load, refreshKey]);

	return (
		<section aria-label={m.DATASETS_SUGGESTIONS_TITLE} className={SECTION_CLASSES}>
			<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.DATASETS_SUGGESTIONS_TITLE}</h3>
			<p className={MUTED}>{m.DATASETS_SUGGESTIONS_HINT}</p>
			{failed ? (
				<div className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
					{failed}
					<Button size="sm" variant="outline" onClick={load}>
						{m.DATA_GATEWAY_RETRY}
					</Button>
				</div>
			) : !list ? (
				<p className={MUTED}>{m.DATASETS_SUGGESTIONS_LOADING}</p>
			) : !list.suggestions.length ? (
				<p className={MUTED}>{m.DATASETS_SUGGESTIONS_EMPTY}</p>
			) : (
				<ul className="flex flex-col divide-y divide-stone-100 dark:divide-stone-800">
					{list.suggestions.map((s) => (
						<li key={s.sourceId} className="flex flex-wrap items-center justify-between gap-2 py-2">
							<div className="flex min-w-0 flex-col gap-1">
								<div className="flex flex-wrap items-center gap-2">
									<span className="truncate text-sm text-stone-800 dark:text-stone-100">{nodeLabel(s.source)}</span>
									<Chip>{nodeTypeLabel(s.source)}</Chip>
									<Chip tone="warn">{m.DATASETS_SUGGESTION_REASONS[s.reason] ?? s.reason}</Chip>
								</div>
								<span className={MUTED}>{m.DATASETS_SUGGESTION_USED_BY(s.consumers.join(", "), s.events)}</span>
							</div>
							{canManage && (
								<Button size="sm" variant="outline" onClick={() => onRegister(prefillOf(s))}>
									{m.DATASETS_REGISTER}
								</Button>
							)}
						</li>
					))}
				</ul>
			)}
			{list && list.unavailable.length > 0 && <p className="text-xs text-amber-700 dark:text-amber-300">{m.DATA_LINEAGE_UNAVAILABLE(list.unavailable.map((o) => m.DATA_LINEAGE_ORIGINS[o] ?? o).join(", "))}</p>}
		</section>
	);
}
