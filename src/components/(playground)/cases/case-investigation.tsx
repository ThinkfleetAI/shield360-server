"use client";

/**
 * SHIELD: the AI investigator on a case: queued, running, what it found, the
 * evidence it proposes linking, and "Investigate with AI" / "Run again" with
 * an optional question. It advises: linking evidence and every other step
 * stays with the person, and the server checks the permission on each.
 */

import { useCallback, useEffect, useState } from "react";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Failed, Loading, useAlertsData } from "@/components/(playground)/alerts/parts";
import { ConfidenceBadge, FindingSummary } from "@/components/(playground)/analyst/finding-body";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { CASE_QUESTION_MAX, type CaseEvidenceSuggestion, type CaseInvestigationView } from "@/lib/platform/analyst/case-investigation/types";
import { formatDateTime } from "@/utils/date";
import { casesApi } from "./parts";

const POLL_MS = 15_000;

export default function CaseInvestigation({ caseId, canManage, closed, onLinked }: { caseId: string; canManage: boolean; closed: boolean; onLinked: () => void }) {
	const m = getMessage();
	const url = `/api/cases/${encodeURIComponent(caseId)}/investigation`;
	const [load, reload, update] = useAlertsData<CaseInvestigationView>(url);
	const [question, setQuestion] = useState("");
	const [busy, setBusy] = useState(false);
	const status = load.state === "ready" ? load.data.status : null;
	const working = status === "pending" || status === "running";

	useEffect(() => {
		if (!working) return;
		// In place, so the panel does not fall back to its loading state on every check.
		const timer = setInterval(() => {
			casesApi<CaseInvestigationView>(url)
				.then((fresh) => update(() => fresh))
				.catch(() => undefined);
		}, POLL_MS);
		return () => clearInterval(timer);
	}, [working, url, update]);

	const run = useCallback(async () => {
		setBusy(true);
		try {
			const fresh = await casesApi<CaseInvestigationView>(url, { method: "POST", body: JSON.stringify({ question }) });
			toast.success(m.CASE_AI_QUEUED, { id: "case-ai" });
			setQuestion("");
			update(() => fresh);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_AI_RUN_FAILED, { id: "case-ai" });
		} finally {
			setBusy(false);
		}
	}, [url, question, update, m]);

	const link = async (s: CaseEvidenceSuggestion) => {
		setBusy(true);
		try {
			await casesApi(`/api/cases/${encodeURIComponent(caseId)}/evidence`, { method: "POST", body: JSON.stringify({ evidence: [{ kind: s.kind, ref: s.ref }] }) });
			toast.success(m.CASE_AI_LINKED, { id: "case-ai" });
			reload();
			onLinked();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_AI_RUN_FAILED, { id: "case-ai" });
		} finally {
			setBusy(false);
		}
	};

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return null;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const view = load.data;
	const finding = view.finding;
	const why = view.reason === "storm_cap" ? m.CASE_AI_STORM_CAP : view.reason ? m.ANALYST_REASON_LABELS[view.reason] || view.reason : "";

	return (
		<div className="flex flex-col gap-2 border-t border-stone-100 pt-3 dark:border-stone-800" data-testid="case-ai">
			<div className="flex flex-wrap items-center gap-2">
				<Sparkles className="h-4 w-4 text-stone-500 dark:text-stone-400" aria-hidden />
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.CASE_AI_TITLE}</span>
				{finding ? <ConfidenceBadge confidence={finding.confidence} /> : null}
				{view.finishedAt && finding ? <span className="text-xs text-stone-500 dark:text-stone-400">{formatDateTime(view.finishedAt)}</span> : null}
			</div>

			{working ? (
				<p className="flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
					<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
					{status === "pending" ? m.ANALYST_INVESTIGATION_PENDING : m.ANALYST_INVESTIGATION_RUNNING}
				</p>
			) : null}
			{view.status === "failed" ? <p className="text-xs text-red-700 dark:text-red-400">{m.ANALYST_INVESTIGATION_FAILED(why)}</p> : null}
			{view.status === "skipped" ? <p className="text-xs text-stone-600 dark:text-stone-300">{why}</p> : null}
			{view.status === "none" ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_AI_NONE}</p> : null}
			{view.status === "done" && !finding ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_AI_EXPIRED}</p> : null}

			{finding ? (
				<>
					{view.question ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_AI_ASKED(view.question)}</p> : null}
					<FindingSummary markdown={finding.summary} />
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_AI_ADVISORY}</p>
				</>
			) : null}

			{view.suggestions.length ? (
				<div className="flex flex-col gap-1" data-testid="case-ai-suggestions">
					<span className="text-xs font-medium text-stone-700 dark:text-stone-300">{m.CASE_AI_SUGGESTED}</span>
					<ul className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300">
						{view.suggestions.map((s) => (
							<li key={s.ref} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-l-2 border-stone-200 pl-3 dark:border-stone-700">
								<span className="font-medium">{m.CASE_EVIDENCE_KIND_LABELS[s.kind]}</span>
								<span>{s.label}</span>
								{s.occurredAt ? <span className="tabular-nums text-stone-500 dark:text-stone-400">{formatDateTime(s.occurredAt)}</span> : null}
								{canManage && !closed ? (
									<DemoReadOnly>
										<Button variant="outline" size="sm" className="h-6 px-2 text-xs" disabled={busy} onClick={() => link(s)}>
											{m.CASE_AI_LINK}
										</Button>
									</DemoReadOnly>
								) : null}
							</li>
						))}
					</ul>
				</div>
			) : null}

			{canManage && !closed && !working ? (
				<div className="flex flex-wrap items-center gap-2">
					<Input
						className="h-8 min-w-48 flex-1 text-sm"
						aria-label={m.CASE_AI_QUESTION}
						placeholder={m.CASE_AI_QUESTION}
						maxLength={CASE_QUESTION_MAX}
						value={question}
						disabled={busy}
						onChange={(e) => setQuestion(e.target.value)}
					/>
					<DemoReadOnly>
						<Button size="sm" variant="outline" disabled={busy} onClick={run}>
							{view.status === "none" || !finding ? m.CASE_AI_RUN : m.CASE_AI_RUN_AGAIN}
						</Button>
					</DemoReadOnly>
				</div>
			) : null}
		</div>
	);
}
