"use client";

// SHIELD: AI analyst — "Explain with AI" in the log explorer. Sends the
// explorer's own filters (the body every panel sends) and shows the analyst's
// answer: what is happening, likely causes, what to check next. It reads
// counts and masked patterns only; a refusal says why (analyst off, no model,
// budget) instead of failing quietly.

import { useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { FindingSummary } from "@/components/(playground)/analyst/finding-body";

type Answer =
	| { status: "ok"; text: string; model: string; patterns: number }
	| { status: "refused"; reason: string }
	| { status: "empty" | "unsupported" }
	| { status: "failed"; errorCode?: string };

type State = { phase: "idle" | "running" | "done" | "error"; answer?: Answer; error?: string };

export default function ExplainLogs({ body }: { body: string | null }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [state, setState] = useState<State>({ phase: "idle" });

	const run = async () => {
		if (!body) return;
		setOpen(true);
		setState({ phase: "running" });
		try {
			const res = await fetch("/api/telemetry/logs/explain", { method: "POST", headers: { "Content-Type": "application/json" }, body });
			const json = await res.json().catch(() => ({}));
			if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : m.LOG_EXPLAIN_FAILED);
			setState({ phase: "done", answer: json.data as Answer });
		} catch (err) {
			setState({ phase: "error", error: err instanceof Error ? err.message : m.LOG_EXPLAIN_FAILED });
		}
	};

	const a = state.answer;
	return (
		<>
			<button
				type="button"
				onClick={run}
				disabled={!body || state.phase === "running"}
				className="inline-flex items-center gap-1.5 rounded-md border border-violet-200 px-2.5 py-1 text-xs font-medium text-violet-700 hover:bg-violet-50 disabled:opacity-60 dark:border-violet-900 dark:text-violet-300 dark:hover:bg-violet-950/40"
			>
				{state.phase === "running" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Sparkles className="h-3.5 w-3.5" aria-hidden />}
				{m.LOG_EXPLAIN_BUTTON}
			</button>
			<Sheet open={open} onOpenChange={setOpen}>
				<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
					<SheetHeader>
						<SheetTitle>{m.LOG_EXPLAIN_TITLE}</SheetTitle>
						<SheetDescription>{m.LOG_EXPLAIN_HELP}</SheetDescription>
					</SheetHeader>
					<div className="mt-4 flex flex-col gap-3">
						{state.phase === "running" ? (
							<p role="status" className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
								<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
								{m.LOG_EXPLAIN_RUNNING}
							</p>
						) : state.phase === "error" ? (
							<p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
								{state.error}
							</p>
						) : a?.status === "ok" ? (
							<>
								<FindingSummary markdown={a.text} />
								<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.LOG_EXPLAIN_MODEL(a.model, a.patterns)}</p>
							</>
						) : a?.status === "refused" ? (
							<p className="text-sm text-amber-800 dark:text-amber-300">{m.LOG_EXPLAIN_REFUSED[a.reason] ?? m.LOG_EXPLAIN_FAILED}</p>
						) : a?.status === "empty" ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.LOG_EXPLAIN_EMPTY}</p>
						) : a?.status === "unsupported" ? (
							<p className="text-sm text-stone-500 dark:text-stone-400">{m.LOG_EXPLAIN_UNSUPPORTED}</p>
						) : a?.status === "failed" ? (
							<p role="alert" className="text-sm text-rose-700 dark:text-rose-300">
								{m.LOG_EXPLAIN_FAILED}
							</p>
						) : null}
						{state.phase === "done" || state.phase === "error" ? (
							<div>
								<Button size="sm" variant="outline" onClick={run}>
									{m.LOG_EXPLAIN_AGAIN}
								</Button>
							</div>
						) : null}
					</div>
				</SheetContent>
			</Sheet>
		</>
	);
}
