"use client";

/**
 * SHIELD: feature flags — segments of the current environment: named sets of
 * conditions that flag rules name with "in segment" / "not in segment". A
 * segment some flag names cannot be deleted (the server refuses it too).
 * Every change goes through the organisation's change control.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Empty, Failed, Field, Forbidden, Loading, ReadOnlyNote, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { ChangeCommentField, commentMissing } from "@/components/(playground)/compliance/change-control/parts";
import { notifyChangeControl } from "@/components/(playground)/compliance/change-control/api";
import getMessage from "@/constants/messages";
import { CHANGE_COMMENT_FIELD, type CommentMode } from "@/lib/platform/change-control/types";
import { OPERATORS, isFlagKey, isSegmentOperator, type Operator } from "@/lib/platform/flags/engine";
import type { SegmentList, SegmentView } from "@/lib/platform/flags/types";
import { FlagApiError, SEGMENTS_URL, flagChange, useFlagData, when } from "./api";
import ConfirmChange, { type PendingConfirm } from "./confirm-change";
import { cn } from "@/lib/utils";

const TH = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
const TD = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";
const CONDITION_OPERATORS = OPERATORS.filter((op) => !isSegmentOperator(op));

type DraftCondition = { attribute: string; operator: Operator; values: string };
type Draft = { key: string; name: string; description: string; conditions: DraftCondition[] };

const split = (text: string) =>
	text
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

function SegmentEditor({ open, segment, commentMode, onClose, onSaved }: { open: boolean; segment: SegmentView | null; commentMode: CommentMode; onClose: () => void; onSaved: () => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState<Draft>({ key: "", name: "", description: "", conditions: [] });
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setDraft(
			segment
				? { key: segment.key, name: segment.name, description: segment.description, conditions: segment.conditions.map((c) => ({ attribute: c.attribute, operator: c.operator, values: c.values.map(String).join(", ") })) }
				: { key: "", name: "", description: "", conditions: [{ attribute: "", operator: "in", values: "" }] }
		);
		setComment("");
		setProblem(null);
	}, [open, segment]);

	const setCondition = (i: number, patch: Partial<DraftCondition>) => setDraft((d) => ({ ...d, conditions: d.conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));

	const save = async () => {
		if (!segment && !isFlagKey(draft.key)) return setProblem(m.FLAG_ERRORS.key_invalid);
		if (!draft.name.trim()) return setProblem(m.FLAG_ERRORS.name_required);
		const conditions = draft.conditions.map((c) => ({ attribute: c.attribute.trim(), operator: c.operator, values: split(c.values) }));
		if (!conditions.length || conditions.some((c) => !c.attribute || !c.values.length)) return setProblem(m.FLAGS_SEGMENT_INCOMPLETE);
		if (commentMissing(commentMode, comment)) return setProblem(m.CHANGE_COMMENT_REQUIRED);
		setBusy(true);
		setProblem(null);
		try {
			const body = {
				...(segment ? {} : { key: draft.key }),
				name: draft.name.trim(),
				description: draft.description.trim(),
				conditions,
				...(comment.trim() ? { [CHANGE_COMMENT_FIELD]: comment.trim() } : {}),
			};
			const { submitted } = segment ? await flagChange(`${SEGMENTS_URL}/${encodeURIComponent(segment.id)}`, "PATCH", body) : await flagChange(SEGMENTS_URL, "POST", body);
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.FLAGS_SEGMENT_SAVED_TOAST, { id: "flags" });
			if (submitted) notifyChangeControl();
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
					<DialogTitle>{segment ? m.FLAGS_SEGMENT_EDIT_TITLE(segment.key) : m.FLAGS_SEGMENT_NEW_TITLE}</DialogTitle>
					<DialogDescription>{m.FLAGS_SEGMENT_EDITOR_HELP}</DialogDescription>
				</DialogHeader>
				<div className="space-y-4">
					<div className="grid gap-3 sm:grid-cols-2">
						<Field label={m.FLAGS_FIELD_KEY} help={segment ? m.FLAGS_FIELD_KEY_FIXED : m.FLAGS_FIELD_KEY_HELP}>
							<Input value={draft.key} disabled={!!segment || busy} onChange={(e) => setDraft({ ...draft, key: e.target.value.toLowerCase() })} placeholder="beta-users" />
						</Field>
						<Field label={m.FLAGS_FIELD_NAME}>
							<Input value={draft.name} maxLength={120} disabled={busy} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
						</Field>
					</div>
					<Field label={m.FLAGS_FIELD_DESCRIPTION}>
						<Textarea value={draft.description} rows={2} maxLength={500} disabled={busy} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
					</Field>
					<section className="space-y-2">
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.FLAGS_SEGMENT_CONDITIONS}</h3>
						{draft.conditions.map((c, i) => (
							<div key={i} className="grid grid-cols-[2.5rem_9rem_10rem_1fr_auto] items-center gap-2">
								<span className="text-xs text-stone-500 dark:text-stone-400">{i === 0 ? m.FLAGS_CONDITION_IF : m.FLAGS_CONDITION_AND}</span>
								<Input aria-label={m.FLAGS_CONDITION_ATTRIBUTE} list="flag-attributes" className="h-8" value={c.attribute} disabled={busy} onChange={(e) => setCondition(i, { attribute: e.target.value })} />
								<select aria-label={m.FLAGS_CONDITION_OPERATOR} className={cn(SELECT_CLASSES, "h-8")} value={c.operator} disabled={busy} onChange={(e) => setCondition(i, { operator: e.target.value as Operator })}>
									{CONDITION_OPERATORS.map((op) => (
										<option key={op} value={op}>
											{m.FLAGS_OPERATOR_LABELS[op]}
										</option>
									))}
								</select>
								<Input aria-label={m.FLAGS_CONDITION_VALUES} placeholder={m.FLAGS_CONDITION_VALUES_PLACEHOLDER} className="h-8" value={c.values} disabled={busy} onChange={(e) => setCondition(i, { values: e.target.value })} />
								<Button type="button" size="icon" variant="ghost" aria-label={m.FLAGS_CONDITION_REMOVE} disabled={busy || draft.conditions.length <= 1} onClick={() => setDraft({ ...draft, conditions: draft.conditions.filter((_, j) => j !== i) })}>
									<Trash2 className="size-4" aria-hidden />
								</Button>
							</div>
						))}
						<Button type="button" size="sm" variant="ghost" disabled={busy || draft.conditions.length >= 20} onClick={() => setDraft({ ...draft, conditions: [...draft.conditions, { attribute: "", operator: "in", values: "" }] })}>
							<Plus className="mr-1 size-3.5" aria-hidden />
							{m.FLAGS_CONDITION_ADD}
						</Button>
					</section>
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
					<Button type="button" disabled={busy} onClick={save}>
						{busy ? m.FLAGS_SAVING : m.FLAGS_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export default function SegmentsPanel({ commentMode }: { commentMode: CommentMode }) {
	const m = getMessage();
	const [load, reload] = useFlagData<SegmentList>(SEGMENTS_URL);
	const [editing, setEditing] = useState<{ segment: SegmentView | null } | null>(null);
	const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
	const segments = load.state === "ready" && Array.isArray(load.data?.segments) ? load.data.segments : [];
	const canManage = load.state === "ready" && load.data.canManage;

	const askDelete = (segment: SegmentView) =>
		setConfirm({
			title: m.FLAGS_SEGMENT_DELETE_TITLE(segment.key),
			description: m.FLAGS_SEGMENT_DELETE_HELP,
			confirmLabel: m.FLAGS_SEGMENT_DELETE,
			destructive: true,
			run: async (comment) => {
				try {
					const { submitted } = await flagChange(`${SEGMENTS_URL}/${encodeURIComponent(segment.id)}`, "DELETE", comment ? { [CHANGE_COMMENT_FIELD]: comment } : {});
					toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.FLAGS_SEGMENT_DELETED_TOAST, { id: "flags" });
					if (submitted) notifyChangeControl();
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
		if (!segments.length) return <Empty>{m.FLAGS_SEGMENTS_EMPTY}</Empty>;
		return (
			<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<table className="w-full text-left text-sm">
					<thead>
						<tr>
							<th className={TH}>{m.FLAGS_SEGMENT_COLUMN}</th>
							<th className={TH}>{m.FLAGS_SEGMENT_CONDITIONS}</th>
							<th className={TH}>{m.FLAGS_SEGMENT_USED_BY}</th>
							<th className={TH}>{m.FLAGS_COLUMN_UPDATED}</th>
							<th className={TH}>
								<span className="sr-only">{m.ACTIONS}</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{segments.map((s) => (
							<tr key={s.id} className="border-t border-stone-200 dark:border-stone-800">
								<td className={TD}>
									<div className="font-medium text-stone-900 dark:text-stone-100">{s.name}</div>
									<code className="text-xs text-stone-500 dark:text-stone-400">{s.key}</code>
								</td>
								<td className={`${TD} text-xs`}>
									{s.conditions.map((c, i) => (
										<div key={i}>
											<code>{c.attribute}</code> {m.FLAGS_OPERATOR_LABELS[c.operator] || c.operator} {c.values.map(String).join(", ")}
										</div>
									))}
								</td>
								<td className={`${TD} text-xs`}>{s.usedBy.length ? s.usedBy.join(", ") : m.FLAGS_SEGMENT_UNUSED}</td>
								<td className={`${TD} whitespace-nowrap text-xs`}>{when(s.updatedAt)}</td>
								<td className={`${TD} whitespace-nowrap`}>
									{canManage ? (
										<div className="flex items-center gap-1">
											<Button size="icon" variant="ghost" aria-label={m.FLAGS_EDIT_LABEL(s.key)} onClick={() => setEditing({ segment: s })}>
												<Pencil className="size-4" aria-hidden />
											</Button>
											<Button size="icon" variant="ghost" aria-label={m.FLAGS_SEGMENT_DELETE_LABEL(s.key)} disabled={s.usedBy.length > 0} title={s.usedBy.length ? m.FLAGS_SEGMENT_IN_USE_HINT : undefined} onClick={() => askDelete(s)}>
												<Trash2 className="size-4" aria-hidden />
											</Button>
										</div>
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
				<p className="max-w-2xl text-sm text-stone-600 dark:text-stone-300">{m.FLAGS_SEGMENTS_HELP}</p>
				{canManage ? (
					<Button size="sm" onClick={() => setEditing({ segment: null })}>
						<Plus className="mr-1 size-3.5" aria-hidden />
						{m.FLAGS_SEGMENT_NEW}
					</Button>
				) : null}
			</div>
			{load.state === "ready" && !canManage ? <ReadOnlyNote /> : null}
			{body()}
			<SegmentEditor open={!!editing} segment={editing?.segment ?? null} commentMode={commentMode} onClose={() => setEditing(null)} onSaved={reload} />
			<ConfirmChange pending={confirm} commentMode={commentMode} onClose={() => setConfirm(null)} />
		</div>
	);
}
