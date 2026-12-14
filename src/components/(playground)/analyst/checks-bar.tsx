"use client";

/**
 * The analyst's own checks, above the Findings inbox: when they last ran and
 * what changed, "Run checks now" for a role that may triage (at most every
 * ten minutes; only the filtered kind when the inbox is filtered to one of
 * the checks' kinds), and — with the inbox filtered to cost — the open cost
 * findings' monthly saving.
 */

import { useState } from "react";
import { Loader2, PiggyBank, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { useDemoReadOnly } from "@/components/(playground)/demo/demo-read-only";
import { isCheckKind, moneyRange, type ChecksStatusView } from "@/lib/platform/analyst/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi, useAlertsData } from "../alerts/parts";

type RunResult = { summary: { raised: number; reopened: number; resolved: number }; status: ChecksStatusView };

export function SavingsBanner({ status }: { status: ChecksStatusView }) {
	const m = getMessage();
	const { savings } = status;
	return (
		<div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/40" role="status">
			<PiggyBank className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" aria-hidden />
			<div className="space-y-0.5">
				<p className="text-xs font-medium uppercase tracking-wide text-emerald-800 dark:text-emerald-300">{m.ANALYST_SAVINGS_TITLE}</p>
				{savings.findings ? (
					<>
						<p className="text-lg font-semibold text-emerald-900 dark:text-emerald-100">{m.ANALYST_SAVINGS_VALUE(moneyRange(savings), savings.findings)}</p>
						<p className="text-xs text-emerald-800 dark:text-emerald-300">{m.ANALYST_SAVINGS_NOTE}</p>
					</>
				) : (
					<p className="text-sm text-emerald-900 dark:text-emerald-100">{m.ANALYST_SAVINGS_NONE}</p>
				)}
			</div>
		</div>
	);
}

/** `kind` narrows "Run checks now" to the kind the inbox is filtered to, when it is one of the checks'. */
export default function ChecksBar({ showSavings, kind, onRan }: { showSavings: boolean; kind?: string; onRan: () => void }) {
	const m = getMessage();
	const [load, , update] = useAlertsData<ChecksStatusView>("/api/analyst/checks");
	const [busy, setBusy] = useState(false);
	const demo = useDemoReadOnly();
	if (load.state !== "ready") return null;
	const status = load.data;
	const scan = status.lastScan;
	const coolingDown = !!status.nextManualRunAt && new Date(status.nextManualRunAt).getTime() > Date.now();
	const runKind = kind && isCheckKind(kind) ? kind : null;

	const run = async () => {
		setBusy(true);
		try {
			const result = await alertsApi<RunResult>("/api/analyst/checks", { method: "POST", body: JSON.stringify(runKind ? { kind: runKind } : {}) });
			update(() => result.status);
			toast.success(m.ANALYST_CHECKS_RAN(result.summary.raised + result.summary.reopened, result.summary.resolved));
			onRan();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ANALYST_REQUEST_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-2">
			{showSavings ? <SavingsBanner status={status} /> : null}
			<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600 dark:text-stone-300">
				<div className="space-y-0.5">
					<p>
						{scan?.running
							? m.ANALYST_CHECKS_RUNNING
							: scan?.startedAt
								? m.ANALYST_CHECKS_LAST_RUN(formatDateTime(scan.finishedAt ?? scan.startedAt), scan.raised, scan.resolved)
								: m.ANALYST_CHECKS_NEVER_RUN}
					</p>
					{scan && scan.failedChecks.length ? <p className="text-amber-700 dark:text-amber-300">{m.ANALYST_CHECKS_FAILED_NOTE(scan.failedChecks.length)}</p> : null}
					{status.canManage && coolingDown && status.nextManualRunAt ? <p>{m.ANALYST_CHECKS_NEXT_RUN(formatDateTime(status.nextManualRunAt))}</p> : null}
				</div>
				{/* SHIELD: the read-only demo's analyst is paused: no "Run checks now". */}
				{status.canManage && !demo ? (
					<Button size="sm" variant="outline" onClick={run} disabled={busy || coolingDown || !!scan?.running}>
						{busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
						{busy ? m.ANALYST_CHECKS_RUN_BUSY : runKind ? m.ANALYST_CHECKS_RUN_KIND[runKind] : m.ANALYST_CHECKS_RUN_NOW}
					</Button>
				) : null}
			</div>
		</div>
	);
}
