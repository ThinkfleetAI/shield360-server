"use client";

/**
 * SHIELD: change control — Compliance → Policy changes: the changes waiting
 * for a second person (approve and apply, reject with a reason, or withdraw
 * your own), every change and what was decided, and the organisation's
 * settings. Buttons show what the caller may do; the routes check again.
 */

import { useState } from "react";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Empty, Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { CHANGE_LIMITS, type PendingChangeView } from "@/lib/platform/change-control/types";
import { CHANGE_CONTROL_URL, type ChangeList, changeApi, notifyChangeControl, useChangeControl, useChangeData, when } from "./api";
import { ChangeControlBanner, DiffTable } from "./parts";
import ChangeControlSettingsPanel from "./settings";

const STATUS_TONE: Record<string, string> = {
	pending: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	applied: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	rejected: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	stale: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
};
const NEUTRAL = "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700";

function StatusBadge({ status }: { status: string }) {
	const m = getMessage();
	return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[status] || NEUTRAL}`}>{m.CHANGE_STATUS_LABELS[status] || status}</span>;
}

function ChangeCard({ change, canApprove }: { change: PendingChangeView; canApprove: boolean }) {
	const m = getMessage();
	const [busy, setBusy] = useState<"" | "approve" | "reject" | "withdraw">("");
	const [rejecting, setRejecting] = useState(false);
	const [note, setNote] = useState("");

	const act = async (action: "approve" | "reject" | "withdraw", body?: unknown, success?: string) => {
		setBusy(action);
		try {
			await changeApi(`${CHANGE_CONTROL_URL}/changes/${encodeURIComponent(change.id)}/${action}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
			toast.success(success || m.CHANGE_APPROVED_TOAST, { id: "change-control" });
			setRejecting(false);
			setNote("");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CHANGE_ACTION_FAILED, { id: "change-control" });
		} finally {
			setBusy("");
			// A stale change was marked so; either way the list reads again.
			notifyChangeControl();
		}
	};

	const title = change.title || m.CHANGE_TARGET_LABELS[change.targetType] || change.targetType;
	const pending = change.status === "pending";
	return (
		<li className="space-y-3 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-0.5">
					<p className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.CHANGE_OPERATION_LABELS[change.operation] || change.operation} · {title}
					</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{m.CHANGE_TARGET_LABELS[change.targetType]} · {m.CHANGE_SUBMITTED_BY(change.author || m.CHANGE_SOMEONE, when(change.createdAt))}
					</p>
				</div>
				<StatusBadge status={change.status} />
			</div>
			{change.comment ? (
				<p className="text-sm text-stone-700 dark:text-stone-300">
					<span className="font-medium">{m.CHANGE_COMMENT_LABEL}: </span>
					{change.comment}
				</p>
			) : null}
			<DiffTable diff={change.diff} />
			{change.status === "stale" ? <p className="text-xs text-amber-800 dark:text-amber-300">{m.CHANGE_STALE_NOTE}</p> : null}
			{!pending && change.decidedAt ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.CHANGE_DECIDED_BY(m.CHANGE_STATUS_LABELS[change.status] || change.status, change.decidedBy || m.CHANGE_SOMEONE, when(change.decidedAt))}
					{change.decisionComment ? ` · ${m.CHANGE_DECISION_COMMENT_LABEL}: ${change.decisionComment}` : ""}
				</p>
			) : null}
			{pending ? (
				<div className="space-y-2 border-t border-stone-200 pt-3 dark:border-stone-800">
					{change.canDecide ? (
						<Textarea
							value={note}
							rows={2}
							maxLength={CHANGE_LIMITS.maxComment}
							placeholder={rejecting ? m.CHANGE_REJECT_REASON_PLACEHOLDER : m.CHANGE_APPROVE_NOTE_PLACEHOLDER}
							aria-label={rejecting ? m.CHANGE_REJECT_REASON_PLACEHOLDER : m.CHANGE_APPROVE_NOTE_PLACEHOLDER}
							onChange={(e) => setNote(e.target.value)}
							className="text-sm"
						/>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{change.canWithdraw ? m.CHANGE_OWN_CHANGE_NOTE : canApprove ? null : m.CHANGE_CANNOT_APPROVE_NOTE}</p>
					)}
					<div className="flex flex-wrap justify-end gap-2">
						{change.canWithdraw ? (
							<Button size="sm" variant="outline" disabled={!!busy} onClick={() => act("withdraw", undefined, m.CHANGE_WITHDRAWN_TOAST)}>
								{busy === "withdraw" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
								{m.CHANGE_WITHDRAW}
							</Button>
						) : null}
						{change.canDecide && rejecting ? (
							<>
								<Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setRejecting(false)}>
									{m.CHANGE_CANCEL}
								</Button>
								<Button size="sm" variant="destructive" disabled={!!busy || !note.trim()} onClick={() => act("reject", { comment: note }, m.CHANGE_REJECTED_TOAST)}>
									{busy === "reject" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
									{m.CHANGE_CONFIRM_REJECT}
								</Button>
							</>
						) : change.canDecide ? (
							<>
								<Button size="sm" variant="outline" disabled={!!busy} onClick={() => setRejecting(true)}>
									{m.CHANGE_REJECT}
								</Button>
								<Button size="sm" disabled={!!busy} onClick={() => act("approve", { comment: note }, m.CHANGE_APPROVED_TOAST)}>
									{busy === "approve" ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
									{m.CHANGE_APPROVE}
								</Button>
							</>
						) : null}
					</div>
				</div>
			) : null}
		</li>
	);
}

function ChangeListView({ status, empty, canApprove }: { status: "pending" | "all"; empty: string; canApprove: boolean }) {
	const m = getMessage();
	const [load, reload] = useChangeData<ChangeList>(`${CHANGE_CONTROL_URL}/changes?status=${status}`);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.CHANGE_LOAD_FAILED} onRetry={reload} />;
	if (!load.data.changes.length) return <Empty>{empty}</Empty>;
	return (
		<ul className="space-y-3">
			{load.data.changes.map((change) => (
				<ChangeCard key={change.id} change={change} canApprove={canApprove} />
			))}
		</ul>
	);
}

export default function PolicyChanges() {
	const m = getMessage();
	const [control] = useChangeControl();
	const [tab, setTab] = useState("pending");
	const pendingCount = control.state === "ready" ? control.data.pendingCount : 0;
	const canApprove = control.state === "ready" && control.data.canApprove;
	return (
		<div className="mx-auto w-full max-w-5xl space-y-4">
			<ChangeControlBanner />
			<Tabs value={tab} onValueChange={setTab}>
				<TabsList>
					<TabsTrigger value="pending">
						{m.CHANGE_CONTROL_TAB_PENDING}
						{pendingCount > 0 ? <span className="ml-1.5 rounded-full bg-sky-600 px-1.5 text-[10px] font-semibold text-white dark:bg-sky-500">{pendingCount}</span> : null}
					</TabsTrigger>
					<TabsTrigger value="all">{m.CHANGE_CONTROL_TAB_ALL}</TabsTrigger>
					<TabsTrigger value="settings">{m.CHANGE_CONTROL_TAB_SETTINGS}</TabsTrigger>
				</TabsList>
				<TabsContent value="pending" className="mt-4">
					<ChangeListView status="pending" empty={m.CHANGE_CONTROL_EMPTY_PENDING} canApprove={canApprove} />
				</TabsContent>
				<TabsContent value="all" className="mt-4">
					<ChangeListView status="all" empty={m.CHANGE_CONTROL_EMPTY_ALL} canApprove={canApprove} />
				</TabsContent>
				<TabsContent value="settings" className="mt-4">
					<ChangeControlSettingsPanel />
				</TabsContent>
			</Tabs>
		</div>
	);
}
