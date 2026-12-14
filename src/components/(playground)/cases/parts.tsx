"use client";

/**
 * SHIELD: what the case and review screens share — badges, the pseudonym
 * with its audited reveal, and how a due date reads.
 */

import { useState } from "react";
import { Eye, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { CaseSeverity, CaseStatus, SubjectType } from "@/lib/platform/cases/types";
import { formatDateTime } from "@/utils/date";

export const casesApi = alertsApi;

const STATUS_TONE: Record<CaseStatus, string> = {
	new: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	investigating: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900",
	escalated: "bg-orange-50 text-orange-800 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	resolved: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	dismissed: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

const SEVERITY_TONE: Record<CaseSeverity, string> = {
	critical: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	high: "bg-orange-50 text-orange-800 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	medium: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	low: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

const BADGE = "inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";

export function CaseStatusBadge({ status }: { status: CaseStatus }) {
	return <span className={`${BADGE} ${STATUS_TONE[status] || STATUS_TONE.new}`}>{getMessage().CASE_STATUS_LABELS[status] || status}</span>;
}

export function CaseSeverityBadge({ severity }: { severity: CaseSeverity }) {
	return <span className={`${BADGE} ${SEVERITY_TONE[severity] || SEVERITY_TONE.medium}`}>{getMessage().CASE_SEVERITY_LABELS[severity] || severity}</span>;
}

/** "Due 14 Oct, 09:00", or "Overdue since …" in red. */
export function DueText({ dueAt, breached }: { dueAt: string; breached: boolean }) {
	const m = getMessage();
	const when = formatDateTime(dueAt);
	return <span className={`text-xs ${breached ? "font-medium text-red-700 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>{breached ? m.CASE_OVERDUE_SINCE(when) : m.CASE_DUE(when)}</span>;
}

/**
 * Who a case or item is about: the pseudonym, and for those allowed, a
 * button that reveals the name. The reveal is recorded on the server.
 */
export function SubjectReveal({ target, id, alias, subjectType, canReveal }: { target: "case" | "review_item"; id: string; alias: string | null; subjectType: SubjectType | null; canReveal: boolean }) {
	const m = getMessage();
	const [name, setName] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	if (!alias) return <span className="text-xs text-stone-500 dark:text-stone-400">{m.CASE_SUBJECT_NONE}</span>;
	const reveal = async () => {
		setBusy(true);
		try {
			const data = await casesApi<{ name: string }>("/api/cases/reveal", { method: "POST", body: JSON.stringify({ type: target, id }) });
			setName(data.name);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CASE_REVEAL_FAILED, { id: "case-reveal" });
		} finally {
			setBusy(false);
		}
	};
	return (
		<span className="inline-flex items-center gap-1.5 text-xs text-stone-700 dark:text-stone-300" data-testid="case-subject">
			<UserRound className="h-3.5 w-3.5" aria-hidden />
			{name ? <span className="font-medium">{name}</span> : <span className="font-mono">{m.CASE_SUBJECT_ALIAS(subjectType === "machine" ? m.CASE_SUBJECT_MACHINE : m.CASE_SUBJECT_PERSON, alias)}</span>}
			{!name && canReveal ? (
				<Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs" disabled={busy} onClick={reveal} title={m.CASE_REVEAL_HINT}>
					<Eye className="mr-1 h-3.5 w-3.5" aria-hidden />
					{m.CASE_REVEAL}
				</Button>
			) : null}
		</span>
	);
}
