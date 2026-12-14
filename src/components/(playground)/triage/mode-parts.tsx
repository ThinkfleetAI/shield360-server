"use client";

// SHIELD: log triage — the states every Groups and Triage view shares:
// loading, failed (with a retry), unavailable for the source, empty, and the
// note that says a result was sampled or cut short.

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { PartialReason } from "@/lib/platform/triage/model";

export function ModeLoading({ children }: { children?: ReactNode }) {
	const m = getMessage();
	return (
		<div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-stone-500 dark:text-stone-400">
			<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
			{children || m.LOG_MODES_LOADING}
		</div>
	);
}

export function ModeFailed({ message, onRetry }: { message: string | null; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="m-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
			<span>{message || m.LOG_MODES_FAILED}</span>
			<Button variant="outline" size="sm" className="h-7" onClick={onRetry}>
				{m.LOG_STREAM_RETRY}
			</Button>
		</div>
	);
}

export function ModeNote({ children }: { children: ReactNode }) {
	return <p className="p-3 text-sm text-stone-500 dark:text-stone-400">{children}</p>;
}

/** What a sampled, clamped or cut-short result leaves out. */
export function PartialNote({ partial, sampleLimit }: { partial: readonly PartialReason[] | undefined; sampleLimit: number }) {
	const m = getMessage();
	if (!partial?.length) return null;
	const parts = partial.map((reason) =>
		reason === "sampled" ? m.LOG_MODES_PARTIAL_SAMPLED(sampleLimit) : reason === "window" ? m.LOG_MODES_PARTIAL_WINDOW : m.LOG_MODES_PARTIAL_BUDGET
	);
	return (
		<p data-partial className="rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
			<span className="font-semibold">{m.LOG_MODES_PARTIAL}</span> {parts.join(" ")}
		</p>
	);
}
