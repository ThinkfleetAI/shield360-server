"use client";

/**
 * SHIELD: feature flags — scheduled rollouts: steps (10% → 50% → 100%) a job
 * applies at their times, each through change control as the schedule's
 * author. Lists every schedule with each step's outcome; a manager can make
 * one and cancel the steps not yet run.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarClock, Plus, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD, type CommentMode } from "@/lib/platform/change-control/types";
import type { FlagAction, FlagView, ScheduleView } from "@/lib/platform/flags/types";
import { FlagApiError, SCHEDULES_URL, flagChange, useFlagData, when } from "./api";
import ActionEditor, { actionText, actionValid, defaultAction } from "./action-editor";
import ConfirmChange, { type PendingConfirm } from "./confirm-change";
import NeedsFlagNote from "./needs-flag";

type ScheduleList = { schedules: ScheduleView[]; canManage: boolean };
type DraftStep = { at: string; action: FlagAction };

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";

/** A datetime-local value an hour from now, rounded to the minute. */
const soon = (hours: number) => {
	const d = new Date(Date.now() + hours * 3_600_000);
	d.setSeconds(0, 0);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function ScheduleEditor({ open, flags, commentMode, onClose, onSaved }: { open: boolean; flags: FlagView[]; commentMode: CommentMode; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const live = flags.filter((f) => !f.archived);
	const [flagId, setFlagId] = useState("");
	const [name, setName] = useState("");
	const [steps, setSteps] = useState<DraftStep[]>([]);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	const flag = live.find((f) => f.id === flagId) ?? null;

	useEffect(() => {
		if (!open) return;
		const first = live[0] ?? null;
		setFlagId(first?.id ?? "");
		setName("");
		setSteps([{ at: soon(1), action: defaultAction(first) }]);
		setComment("");
		setProblem(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);

	const chooseFlag = (id: string) => {
		setFlagId(id);
		const next = live.find((f) => f.id === id) ?? null;
		setSteps((s) => s.map((step) => ({ ...step, action: defaultAction(next) })));
	};

	const save = async () => {
		if (!flag) return setProblem(m.FLAGS_PICK_FLAG);
		if (!steps.length || steps.some((s) => !s.at || !actionValid(s.action, flag))) return setProblem(m.FLAGS_SCHEDULE_INCOMPLETE);
		if (commentMissing(commentMode, comment)) return setProblem(m.CHANGE_COMMENT_REQUIRED);
		setBusy(true);
		setProblem(null);
		try {
			await flagChange(SCHEDULES_URL, "POST", {
				flagId: flag.id,
				name: name.trim(),
				steps: steps.map((s) => ({ at: new Date(s.at).toISOString(), action: s.action })),
				...(comment.trim() ? { [CHANGE_COMMENT_FIELD]: comment.trim() } : {}),
			});
			toast.success(m.FLAGS_SCHEDULE_CREATED_TOAST, { id: "flags" });
			onSaved();
			onClose();
		} catch (e) {
			const where = e instanceof FlagApiError && e.detail?.path ? ` (${e.detail.path})` : "";
			setProblem(e instanceof Error ? `${e.message}${where}` : m.FLAGS_SAVE_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => (!next ? onClose() : undefined)}>
			<DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>{m.FLAGS_SCHEDULE_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.FLAGS_SCHEDULE_EDITOR_HELP}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.FLAGS_FLAG}>
							<select className={SELECT_CLASSES} value={flagId} disabled={busy || !live.length} onChange={(e) => chooseFlag(e.target.value)}>
								{live.map((f) => (
									<option key={f.id} value={f.id}>
										{f.name} ({f.key})
									</option>
								))}
							</select>
						</Field>
						<Field label={m.FLAGS_SCHEDULE_NAME}>
							<Input value={name} maxLength={120} disabled={busy} onChange={(e) => setName(e.target.value)} placeholder={m.FLAGS_SCHEDULE_NAME_PLACEHOLDER} />
						</Field>
					</div>
					{steps.map((step, i) => (
						<div key={i} className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
							<div className="flex items-center gap-2">
								<span className="text-xs font-semibold text-stone-500 dark:text-stone-400">{m.FLAGS_SCHEDULE_STEP(i + 1)}</span>
								<Input
									type="datetime-local"
									aria-label={m.FLAGS_SCHEDULE_STEP_AT}
									className="h-8 w-56"
									value={step.at}
									disabled={busy}
									onChange={(e) => setSteps(steps.map((s, j) => (j === i ? { ...s, at: e.target.value } : s)))}
								/>
								<Button type="button" size="icon" variant="ghost" aria-label={m.FLAGS_SCHEDULE_STEP_REMOVE} disabled={busy || steps.length <= 1} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>
									<Trash2 className="size-4" aria-hidden />
								</Button>
							</div>
							<ActionEditor idPrefix={`step-${i}`} value={step.action} flag={flag} disabled={busy} onChange={(action) => setSteps(steps.map((s, j) => (j === i ? { ...s, action } : s)))} />
						</div>
					))}
					<Button type="button" size="sm" variant="outline" disabled={busy || steps.length >= 20 || !flag} onClick={() => setSteps([...steps, { at: soon(steps.length + 1), action: defaultAction(flag) }])}>
						<Plus className="mr-1 size-3.5" aria-hidden />
						{m.FLAGS_SCHEDULE_STEP_ADD}
					</Button>
					<ChangeCommentField mode={commentMode} value={comment} onChange={setComment} disabled={busy} />
					{problem ? (
						<p role="alert" className="text-sm text-red-700 dark:text-red-400">
							{problem}
						</p>
					) : null}
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
						{m.FLAGS_CANCEL}
					</Button>
					<Button type="button" disabled={busy || !flag} onClick={save}>
						{busy ? m.FLAGS_SAVING : m.FLAGS_SCHEDULE_CREATE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function SchedulesPanel({ flags, onCreateFlag, commentMode }: { flags: FlagView[]; onCreateFlag?: () => void; commentMode: CommentMode }) {
	const m = getMessage();
	const [load, reload] = useFlagData<ScheduleList>(SCHEDULES_URL);
	const [creating, setCreating] = useState(false);
	const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
	const schedules = load.state === "ready" && Array.isArray(load.data?.schedules) ? load.data.schedules : [];
	const canManage = load.state === "ready" && load.data.canManage;

	const askCancel = (s: ScheduleView) =>
		setConfirm({
			title: m.FLAGS_SCHEDULE_CANCEL_TITLE(s.name || s.flagKey),
			description: m.FLAGS_SCHEDULE_CANCEL_HELP,
			confirmLabel: m.FLAGS_SCHEDULE_CANCEL,
			destructive: true,
			run: async () => {
				try {
					await flagChange(`${SCHEDULES_URL}/${encodeURIComponent(s.id)}/cancel`, "POST", {});
					toast.success(m.FLAGS_SCHEDULE_CANCELLED_TOAST, { id: "flags" });
					reload();
				} catch (err) {
					toast.error(err instanceof Error ? err.message : m.FLAGS_SAVE_FAILED, { id: "flags" });
				}
			},
		});

	const body = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		if (!schedules.length) return <Empty>{m.FLAGS_SCHEDULES_EMPTY}</Empty>;
		return (
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_FLAG}</th>
							<th className={TH}>{m.FLAGS_SCHEDULE_STEPS}</th>
							<th className={TH}>{m.FLAGS_COLUMN_STATE}</th>
							<th className={TH}>
								<span className="sr-only">{m.ACTIONS}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{schedules.map((s) => (
							<tr key={s.id} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<div className="font-medium text-stone-900 dark:text-stone-100">{s.name || s.flagKey}</div>
									<code className="text-xs text-stone-500 dark:text-stone-400">{s.flagKey}</code>
									{s.createdBy ? <div className="text-xs text-stone-500 dark:text-stone-400">{m.FLAGS_BY(s.createdBy)}</div> : null}
								</td>
								<td className={`${TD} text-xs`}>
									<ol className="space-y-1">
										{s.steps.map((step, i) => (
											<li key={i}>
												<span className="font-medium">{when(step.at)}</span> · {actionText(step.action)} · <span className="text-stone-500 dark:text-stone-400">{m.FLAGS_STEP_STATUS[step.status] || step.status}</span>
												{step.note ? <div className="text-stone-500 dark:text-stone-400">{step.note}</div> : null}
											</li>
										))}
									</ol>
								</td>
								<td className={`${TD} text-xs`}>{m.FLAGS_SCHEDULE_STATUS[s.status] || s.status}</td>
								<td className={`${TD} whitespace-nowrap`}>
									{canManage && s.status === "active" ? (
										<Button size="icon" variant="ghost" aria-label={m.FLAGS_SCHEDULE_CANCEL_LABEL(s.name || s.flagKey)} onClick={() => askCancel(s)}>
											<XCircle className="size-4" aria-hidden />
										</Button>
									) : null}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		);
	};

	return (
		<div className="space-y-3">
			<div className="flex items-start justify-between gap-3">
				<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-300">{m.FLAGS_SCHEDULES_HELP}</p>
				{canManage ? (
					<Button size="sm" disabled={!flags.some((f) => !f.archived)} onClick={() => setCreating(true)}>
						<CalendarClock className="mr-1 size-3.5" aria-hidden />
						{m.FLAGS_SCHEDULE_NEW}
					</Button>
				) : null}
			</div>
			{load.state === "ready" && !canManage ? <ReadOnlyNote /> : null}
			{canManage && !flags.some((f) => !f.archived) ? <NeedsFlagNote what="schedules" onCreateFlag={onCreateFlag} /> : null}
			{body()}
			<ScheduleEditor open={creating} flags={flags} commentMode={commentMode} onClose={() => setCreating(false)} onSaved={reload} />
			<ConfirmChange pending={confirm} commentMode="off" onClose={() => setConfirm(null)} />
		</div>
	);
}
