"use client";

/**
 * SHIELD: change control — the version history of the enforcement policy
 * being edited (the organisation's, or the current environment's overrides):
 * each version with what changed, who changed and approved it and why, and
 * Revert. A revert is a change like any other: a freeze stops it, a required
 * comment is asked for, and with approval required it waits for a second
 * person.
 */

import { useState } from "react";
import { toast } from "sonner";
import { History, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/(playground)/compliance/parts";
import { Empty, Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
import getMessage from "@/constants/messages";
import type { PolicyVersionView } from "@/lib/platform/change-control/types";
import { CHANGE_CONTROL_URL, type SubmittedBody, type VersionList, changeApi, commentModeOf, notifyChangeControl, useChangeControl, useChangeData, when } from "./api";
import { ChangeCommentField, DiffTable, commentMissing } from "./parts";

function VersionItem({ version, canRevert, onReverted }: { version: PolicyVersionView; canRevert: boolean; onReverted: () => void }) {
	const m = getMessage();
	const [control] = useChangeControl();
	const mode = commentModeOf(control);
	const [open, setOpen] = useState(false);
	const [comment, setComment] = useState("");
	const [busy, setBusy] = useState(false);

	const revert = async () => {
		setBusy(true);
		try {
			const { status, body } = await changeApi<SubmittedBody>(`${CHANGE_CONTROL_URL}/versions/${encodeURIComponent(version.id)}/revert`, {
				method: "POST",
				body: JSON.stringify(comment.trim() ? { changeComment: comment } : {}),
			});
			toast.success(status === 202 || body.submittedForApproval ? m.CHANGE_SUBMITTED_TOAST : m.POLICY_VERSION_REVERTED_TOAST, { id: "enforcement-policy" });
			setOpen(false);
			setComment("");
			notifyChangeControl();
			onReverted();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.CHANGE_ACTION_FAILED, { id: "enforcement-policy" });
		} finally {
			setBusy(false);
		}
	};

	const meta = [
		m.POLICY_VERSION_CHANGE_LABELS[version.change] || version.change,
		version.revertedFromVersion ? m.POLICY_VERSION_REVERTED_FROM(version.revertedFromVersion) : "",
		version.changedBy ? m.POLICY_VERSION_BY(version.changedBy) : "",
		version.approvedBy ? m.POLICY_VERSION_APPROVED_BY(version.approvedBy) : "",
		version.source === "legacy" ? m.POLICY_VERSION_FROM_OLDER_CLIENT : "",
		when(version.createdAt),
	].filter(Boolean);

	return (
		<li className="space-y-2 border-t border-stone-200 pt-3 first:border-t-0 first:pt-0 dark:border-stone-800">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-sm text-stone-800 dark:text-stone-200">
					<span className="font-medium">{m.POLICY_VERSION_LABEL(version.version)}</span>
					<span className="text-xs text-stone-500 dark:text-stone-400"> · {meta.join(" · ")}</span>
				</p>
				{version.current ? (
					<span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900">
						{m.POLICY_VERSION_CURRENT}
					</span>
				) : canRevert ? (
					<Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen((v) => !v)}>
						{m.POLICY_VERSION_REVERT}
					</Button>
				) : null}
			</div>
			{version.comment ? <p className="text-xs text-stone-600 dark:text-stone-300">{version.comment}</p> : null}
			<DiffTable diff={version.diff} />
			{open ? (
				<div className="space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
					<ChangeCommentField mode={mode} value={comment} onChange={setComment} disabled={busy} />
					<div className="flex justify-end gap-2">
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
							{m.CHANGE_CANCEL}
						</Button>
						<Button size="sm" disabled={busy || commentMissing(mode, comment)} onClick={revert}>
							{busy ? <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden /> : null}
							{m.POLICY_VERSION_REVERT}
						</Button>
					</div>
				</div>
			) : null}
		</li>
	);
}

function VersionListView({ scope }: { scope: "organisation" | "environment" }) {
	const m = getMessage();
	const { reload: reloadPolicy } = useEnforcementPolicy();
	const [load, reload] = useChangeData<VersionList>(`${CHANGE_CONTROL_URL}/versions?scope=${scope}`);
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message || m.CHANGE_LOAD_FAILED} onRetry={reload} />;
	if (!load.data.versions.length) return <Empty>{m.POLICY_HISTORY_EMPTY}</Empty>;
	return (
		<ol className="space-y-3">
			{load.data.versions.map((version) => (
				<VersionItem
					key={version.id}
					version={version}
					canRevert={load.data.canRevert}
					onReverted={() => {
						reload();
						reloadPolicy();
					}}
				/>
			))}
		</ol>
	);
}

export default function PolicyHistory() {
	const m = getMessage();
	const { scope } = useEnforcementPolicy();
	const [open, setOpen] = useState(false);
	return (
		<Panel
			title={m.POLICY_HISTORY_TITLE}
			actions={
				<Button size="sm" variant="ghost" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
					<History className="mr-1.5 size-3.5" aria-hidden />
					{open ? m.POLICY_HISTORY_HIDE : m.POLICY_HISTORY_SHOW}
				</Button>
			}
		>
			{open ? (
				<VersionListView key={scope} scope={scope} />
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.POLICY_HISTORY_SCOPE(scope === "organisation" ? m.CENTRAL_POLICY_SCOPE_ORGANISATION : m.CHANGE_TARGET_LABELS.enforcement_override)}
				</p>
			)}
		</Panel>
	);
}
