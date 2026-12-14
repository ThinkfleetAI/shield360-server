"use client";

/**
 * An AI analyst policy suggestion, opened on the screen that makes the
 * change: ?suggestion=<finding>&option=<option> in the address. The screen
 * reads the change laid over its current state from the analyst's suggestion
 * route (which only fills it in for a caller who may save it), puts it in its
 * draft, and shows a banner. Nothing is saved here: the person reviews the
 * draft and saves through the screen's own route.
 */

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Sparkles } from "lucide-react";
import getMessage from "@/constants/messages";
import { suggestionRef } from "@/lib/platform/analyst/suggestions";
import type { SuggestionOption } from "@/lib/platform/analyst/types";
import { alertsApi } from "../alerts/parts";

export type SuggestionPrefill<P> =
	| { state: "none" }
	| { state: "loading" }
	| { state: "forbidden" }
	| { state: "error"; message: string }
	| { state: "ready"; option: SuggestionOption; proposed: P };

type View<P> = { option: SuggestionOption; canApply: boolean; proposed?: P };

/** The suggestion named in the address, if any, with the proposed state when the caller may apply it. */
export function useSuggestionPrefill<P>(): SuggestionPrefill<P> {
	const params = useSearchParams();
	const ref = suggestionRef(params);
	const findingId = ref?.findingId ?? "";
	const optionId = ref?.optionId ?? "";
	const [prefill, setPrefill] = useState<SuggestionPrefill<P>>(ref ? { state: "loading" } : { state: "none" });
	useEffect(() => {
		if (!findingId || !optionId) {
			setPrefill({ state: "none" });
			return;
		}
		let live = true;
		setPrefill({ state: "loading" });
		alertsApi<View<P>>(`/api/analyst/findings/${encodeURIComponent(findingId)}/suggestion?option=${encodeURIComponent(optionId)}`)
			.then((view) => {
				if (!live) return;
				if (!view.canApply || view.proposed === undefined) setPrefill({ state: "forbidden" });
				else setPrefill({ state: "ready", option: view.option, proposed: view.proposed });
			})
			.catch((err: unknown) => live && setPrefill({ state: "error", message: err instanceof Error ? err.message : getMessage().ANALYST_SUGGESTION_LOAD_FAILED }));
		return () => {
			live = false;
		};
	}, [findingId, optionId]);
	return prefill;
}

export function SuggestionBanner({ prefill }: { prefill: SuggestionPrefill<unknown> }) {
	const m = getMessage();
	if (prefill.state === "none" || prefill.state === "loading") return null;
	const tone =
		prefill.state === "ready"
			? "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200"
			: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200";
	const text =
		prefill.state === "ready"
			? `${m.ANALYST_SUGGESTION_BANNER} (${m.ANALYST_SUGGESTION_OPTION_LABELS[prefill.option.id] ?? prefill.option.id})`
			: prefill.state === "forbidden"
				? m.ANALYST_SUGGESTION_BANNER_FORBIDDEN
				: prefill.message;
	return (
		<div role="status" className={`flex items-start gap-2 rounded-lg border p-3 text-sm ${tone}`}>
			<Sparkles className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
			<span>{text}</span>
		</div>
	);
}
