"use client";

/**
 * SHIELD: activity provenance — one session: its steps in order (its
 * sub-agents' too), what it cost, who approved what, and the chain of
 * delegation it ran under.
 */

import { useEffect, useState } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { SessionRollup } from "@/lib/platform/provenance/queries";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { DelegationChain } from "./provenance-detail";
import { actionTypeLabel, approvalLabel, PrivilegeBadge, ResultBadge, targetSummary, usd } from "./labels";

export default function ProvenanceSessionSheet({ sessionId, onClose, onOpen }: { sessionId: string | null; onClose: () => void; onOpen: (recordId: string) => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ status: "idle" | "loading" | "error" | "missing" } | { status: "ready"; session: SessionRollup }>({ status: "idle" });

	useEffect(() => {
		if (!sessionId) return;
		let cancelled = false;
		setState({ status: "loading" });
		fetch(`/api/provenance/session?id=${encodeURIComponent(sessionId)}`, { headers: getRequestHeaders({}) })
			.then(async (response) => {
				if (cancelled) return;
				if (response.status === 404) return setState({ status: "missing" });
				if (!response.ok) return setState({ status: "error" });
				const body = (await response.json()) as { data: SessionRollup };
				if (!cancelled) setState({ status: "ready", session: body.data });
			})
			.catch(() => !cancelled && setState({ status: "error" }));
		return () => {
			cancelled = true;
		};
	}, [sessionId]);

	return (
		<Sheet open={!!sessionId} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-3xl">
				<SheetHeader>
					<SheetTitle>{m.PROVENANCE_SESSION_TITLE}</SheetTitle>
					<SheetDescription className="font-mono text-xs">{sessionId}</SheetDescription>
				</SheetHeader>
				{state.status === "loading" || state.status === "idle" ? <IntermediateState type="loading" /> : null}
				{state.status === "error" ? <p className="mt-4 text-sm text-red-600 dark:text-red-400">{m.PROVENANCE_LOAD_FAILED}</p> : null}
				{state.status === "missing" ? <p className="mt-4 text-sm text-stone-500 dark:text-stone-400">{m.PROVENANCE_NOT_FOUND}</p> : null}
				{state.status === "ready" ? <SessionBody session={state.session} onOpen={onOpen} /> : null}
			</SheetContent>
		</Sheet>
	);
}

function SessionBody({ session, onOpen }: { session: SessionRollup; onOpen: (recordId: string) => void }) {
	const m = getMessage();
	const t = session.totals;
	const approvalsFor = (toolCallId: string) => (toolCallId ? session.approvals.filter((a) => a.toolCallId === toolCallId) : []);
	return (
		<div className="mt-4 space-y-5">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<ValueTile label={m.PROVENANCE_SESSION_COST} value={usd(t.costUsd + t.toolCostUsd)} hint={m.PROVENANCE_TOKENS(t.inputTokens, t.outputTokens)} />
				<Tile label={m.PROVENANCE_TILE_ACTIONS} value={t.actions} />
				<Tile label={m.PROVENANCE_SESSION_SUCCEEDED} value={t.succeeded} tone="text-emerald-600 dark:text-emerald-400" />
				<Tile label={m.PROVENANCE_SESSION_FAILED_DENIED} value={t.failed + t.denied} tone="text-red-600 dark:text-red-400" />
			</div>
			{session.summary?.sessionOutcome ? (
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.PROVENANCE_SESSION_OUTCOME(m.PROVENANCE_SESSION_OUTCOME_LABELS[session.summary.sessionOutcome] || session.summary.sessionOutcome)}</p>
			) : null}
			<section className="space-y-2">
				<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PROVENANCE_GROUP_AUTHORITY}</h3>
				<DelegationChain hops={session.delegation} />
			</section>
			<section className="space-y-2">
				<h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.PROVENANCE_SESSION_STEPS}</h3>
				{session.truncated ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.PROVENANCE_SESSION_TRUNCATED}</p> : null}
				<ol className="divide-y divide-stone-100 rounded-lg border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
					{session.steps.map((step, i) => (
						<li key={step.recordId}>
							<button type="button" onClick={() => onOpen(step.recordId)} className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-stone-50 dark:hover:bg-stone-800/40">
								<span className="w-6 shrink-0 pt-0.5 text-right text-xs tabular-nums text-stone-400 dark:text-stone-500">{i + 1}</span>
								<span className="min-w-0 flex-1">
									<span className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
										<span className="tabular-nums">{formatDateTime(step.occurredAt)}</span>
										<span className="font-medium text-stone-700 dark:text-stone-200">{actionTypeLabel(step.actionType)}</span>
										{step.actionTool ? <span>{step.actionTool}</span> : null}
										{step.sessionId !== session.sessionId ? <span className="rounded-sm bg-violet-50 px-1 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300">{m.PROVENANCE_SUBAGENT_STEP}</span> : null}
									</span>
									{step.actionText ? <code className="block truncate font-mono text-xs text-stone-800 dark:text-stone-200">{step.actionText}</code> : null}
									<span className="block truncate text-xs text-stone-500 dark:text-stone-400">{targetSummary(step.target)}</span>
									{approvalsFor(step.toolCallId).map((a) => (
										<span key={a.recordId} className="block text-xs text-sky-700 dark:text-sky-400">
											{m.PROVENANCE_APPROVAL_LINE(approvalLabel(a.approvalDecision), a.approvalBy, a.approvalAt ? formatDateTime(a.approvalAt) : "", a.permissionMode)}
										</span>
									))}
								</span>
								<span className="flex shrink-0 flex-col items-end gap-1">
									<ResultBadge value={step.result} />
									{step.privilegeLevel !== "standard" ? <PrivilegeBadge value={step.privilegeLevel} /> : null}
									<span className="text-xs tabular-nums text-stone-500 dark:text-stone-400">{step.costUsd ? usd(step.costUsd) : ""}</span>
								</span>
							</button>
						</li>
					))}
				</ol>
			</section>
		</div>
	);
}
