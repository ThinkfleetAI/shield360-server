"use client";

/**
 * SHIELD: activity provenance integrity — "Verify integrity" on Monitor →
 * Activity provenance. Asks the server to re-hash the records in the time
 * range shown, check each link of their hash chain and the signatures of the
 * checkpoints covering them, and shows what it found: intact, the first
 * record where the chain breaks, what is missing, which checkpoints failed.
 */

import { useState } from "react";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { ProvenanceVerification } from "@/lib/platform/provenance/verify";
import { getRequestHeaders } from "@/utils/api";

type State = { state: "idle" } | { state: "verifying" } | { state: "error" } | { state: "done"; result: ProvenanceVerification };

export default function ProvenanceIntegrity({ range }: { range: { start: string; end: string } }) {
	const m = getMessage();
	const [check, setCheck] = useState<State>({ state: "idle" });

	const verify = async () => {
		setCheck({ state: "verifying" });
		try {
			const response = await fetch(`/api/provenance/verify?${new URLSearchParams(range).toString()}`, { headers: getRequestHeaders({}) });
			if (!response.ok) return setCheck({ state: "error" });
			const body = (await response.json()) as { data?: ProvenanceVerification };
			setCheck(body.data ? { state: "done", result: body.data } : { state: "error" });
		} catch {
			setCheck({ state: "error" });
		}
	};

	return (
		<section className="rounded-lg border border-stone-200 bg-white p-4 text-sm dark:border-stone-800 dark:bg-stone-900" aria-live="polite">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.PROVENANCE_VERIFY_TITLE}</h2>
					<p className="mt-0.5 max-w-2xl text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_VERIFY_HINT}</p>
				</div>
				<Button size="sm" variant="outline" onClick={() => void verify()} disabled={check.state === "verifying"}>
					<ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
					{check.state === "verifying" ? m.PROVENANCE_VERIFYING : m.PROVENANCE_VERIFY_ACTION}
				</Button>
			</div>
			{check.state === "error" ? <p className="mt-3 text-sm text-red-700 dark:text-red-300">{m.PROVENANCE_VERIFY_FAILED}</p> : null}
			{check.state === "done" ? <Result result={check.result} /> : null}
		</section>
	);
}

function headline(result: ProvenanceVerification): string {
	const m = getMessage();
	if (result.firstBrokenSeq) return m.PROVENANCE_VERIFY_BROKEN(result.firstBrokenSeq);
	if (result.checkpoints.failures.length) return m.PROVENANCE_VERIFY_CHECKPOINT_FAILED(result.checkpoints.failures.length);
	if (result.headMismatch) return m.PROVENANCE_VERIFY_HEAD_MISMATCH;
	return m.PROVENANCE_VERIFY_BEYOND_HEAD(result.beyondHead);
}

function Result({ result }: { result: ProvenanceVerification }) {
	const m = getMessage();
	if (result.disabled) return <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">{m.PROVENANCE_VERIFY_DISABLED}</p>;
	if (result.empty || (!result.checked && !result.erased?.count && !result.expired?.count)) return <p className="mt-3 text-sm text-stone-600 dark:text-stone-400">{m.PROVENANCE_VERIFY_EMPTY}</p>;
	const issues = (Object.entries(result.counts) as [string, number][]).filter(([, n]) => n > 0);
	const failures = result.checkpoints.failures.length;
	return (
		<div className="mt-3 space-y-1.5">
			{result.ok ? (
				<p className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
					<ShieldCheck className="h-4 w-4" />
					{m.PROVENANCE_VERIFY_OK(result.checked, result.from, result.to)}
				</p>
			) : (
				<p className="flex items-center gap-1.5 font-medium text-red-700 dark:text-red-300">
					<ShieldAlert className="h-4 w-4" />
					{headline(result)}
				</p>
			)}
			{issues.length ? (
				<ul className="ml-6 list-disc text-stone-700 dark:text-stone-300">
					{issues.map(([kind, n]) => (
						<li key={kind}>
							{m.PROVENANCE_VERIFY_ISSUE_LABELS[kind] || kind}: <span className="tabular-nums">{n.toLocaleString()}</span>
						</li>
					))}
				</ul>
			) : null}
			{result.erased?.count ? <p className="text-xs text-stone-600 dark:text-stone-400">{m.PROVENANCE_VERIFY_ERASED(result.erased.count, result.erased.auditEventIds.length)}</p> : null}
			{result.categories?.writeFailed ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.PROVENANCE_VERIFY_WRITE_FAILED(result.categories.writeFailed)}</p> : null}
			{result.expired?.count && result.expired.throughSeq ? (
				<p className="text-xs text-stone-600 dark:text-stone-400">{m.PROVENANCE_VERIFY_EXPIRED(result.expired.count, result.expired.throughSeq)}</p>
			) : null}
			{result.checkpoints.checked ? <p className="text-xs text-stone-600 dark:text-stone-400">{m.PROVENANCE_VERIFY_CHECKPOINTS(result.checkpoints.valid, result.checkpoints.checked)}</p> : null}
			{failures && result.firstBrokenSeq ? <p className="text-xs text-red-700 dark:text-red-300">{m.PROVENANCE_VERIFY_CHECKPOINT_FAILED(failures)}</p> : null}
			{result.headMismatch && (result.firstBrokenSeq || failures) ? <p className="text-xs text-red-700 dark:text-red-300">{m.PROVENANCE_VERIFY_HEAD_MISMATCH}</p> : null}
			{result.beyondHead && (result.firstBrokenSeq || failures || result.headMismatch) ? <p className="text-xs text-red-700 dark:text-red-300">{m.PROVENANCE_VERIFY_BEYOND_HEAD(result.beyondHead)}</p> : null}
			{result.uncheckpointed ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.PROVENANCE_VERIFY_UNSIGNED(result.uncheckpointed)}</p> : null}
		</div>
	);
}
