"use client";

/**
 * SHIELD: change control — the pieces the policy and detection screens use:
 * the banner (a freeze in force or coming, approval required, how many
 * changes wait), the change comment field, and a diff table that shows a
 * redacted value only as "Redacted values changed".
 */

import Link from "next/link";
import { Lock, ShieldCheck, Snowflake } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { CHANGE_LIMITS, type CommentMode, type DiffEntry } from "@/lib/platform/change-control/types";
import { CHANGE_CONTROL_PAGE } from "@/lib/platform/change-control/links";
import { useChangeControl, when } from "./api";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

/** Says what change control means here and now. Nothing while loading or when it cannot be read: the save routes still enforce it. */
export function ChangeControlBanner() {
	// SHIELD: workspace isolation — the approvals page is Compliance's; elsewhere the banner counts what waits.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [load] = useChangeControl();
	const review = inWorkspace(CHANGE_CONTROL_PAGE);
	if (load.state !== "ready") return null;
	const { settings, freeze, pendingCount } = load.data;
	const scheduled = freeze.enabled && !freeze.inForce && !!freeze.startsAt && Date.parse(freeze.startsAt) > Date.now();
	const showApproval = settings.requireApproval || pendingCount > 0;
	if (!freeze.inForce && !scheduled && !showApproval) return null;
	return (
		<div className="space-y-2">
			{freeze.inForce ? (
				<div role="status" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
					<Snowflake className="mt-0.5 size-4 shrink-0" aria-hidden />
					<div>
						<p className="font-medium">{m.CHANGE_FREEZE_BANNER_TITLE}</p>
						<p>{m.CHANGE_FREEZE_BANNER(freeze.reason, freeze.endsAt ? when(freeze.endsAt) : null)}</p>
						{!freeze.stopsYou ? <p className="mt-1 text-xs">{m.CHANGE_FREEZE_BANNER_EXEMPT}</p> : null}
					</div>
				</div>
			) : scheduled ? (
				<p className="flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
					<Snowflake className="size-3.5" aria-hidden />
					{m.CHANGE_FREEZE_SCHEDULED(when(freeze.startsAt))}
				</p>
			) : null}
			{showApproval ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
					<span className="flex items-center gap-2">
						<ShieldCheck className="size-4 shrink-0" aria-hidden />
						{settings.requireApproval ? m.CHANGE_APPROVAL_BANNER : null}
					</span>
					{pendingCount > 0 && review ? (
						<Link href={review} className="inline-flex items-center gap-2 text-sm font-medium text-sky-800 hover:underline dark:text-sky-300">
							<span className="rounded-full bg-sky-600 px-2 py-0.5 text-xs font-semibold text-white dark:bg-sky-500">{pendingCount}</span>
							{m.CHANGE_PENDING_LINK(pendingCount)} · {m.CHANGE_REVIEW}
						</Link>
					) : pendingCount > 0 ? (
						<span className="inline-flex items-center gap-2 text-sm font-medium">
							<span className="rounded-full bg-sky-600 px-2 py-0.5 text-xs font-semibold text-white dark:bg-sky-500">{pendingCount}</span>
							{m.CHANGE_PENDING_LINK(pendingCount)}
						</span>
					) : null}
				</div>
			) : null}
		</div>
	);
}

/** The comment a change carries; nothing when the organisation does not ask for one. */
export function ChangeCommentField({ mode, value, onChange, disabled }: { mode: CommentMode; value: string; onChange: (value: string) => void; disabled?: boolean }) {
	const m = getMessage();
	if (mode === "off") return null;
	const label = mode === "required" ? m.CHANGE_COMMENT_FIELD_REQUIRED_LABEL : m.CHANGE_COMMENT_FIELD_LABEL;
	return (
		<label className="block space-y-1 text-xs font-medium text-stone-600 dark:text-stone-300">
			<span>{label}</span>
			<Textarea
				value={value}
				rows={2}
				maxLength={CHANGE_LIMITS.maxComment}
				placeholder={m.CHANGE_COMMENT_PLACEHOLDER}
				disabled={disabled}
				aria-required={mode === "required"}
				onChange={(e) => onChange(e.target.value)}
				className="text-sm"
			/>
		</label>
	);
}

/** Whether a save may go ahead with this comment. */
export const commentMissing = (mode: CommentMode, value: string) => mode === "required" && !value.trim();

const CELL = "px-3 py-1.5 align-top";

export function DiffTable({ diff }: { diff: DiffEntry[] }) {
	const m = getMessage();
	if (!diff.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.CHANGE_DIFF_EMPTY}</p>;
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-left text-xs">
				<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
					<tr>
						<th className={CELL}>{m.CHANGE_DIFF_SETTING}</th>
						<th className={CELL}>{m.CHANGE_DIFF_BEFORE}</th>
						<th className={CELL}>{m.CHANGE_DIFF_AFTER}</th>
					</tr>
				</thead>
				<tbody>
					{diff.map((entry) => (
						<tr key={entry.path} className="border-t border-stone-200 dark:border-stone-800">
							<td className={`${CELL} font-mono text-stone-700 dark:text-stone-300`}>{entry.path}</td>
							{entry.redacted ? (
								<td colSpan={2} className={`${CELL} text-stone-500 dark:text-stone-400`}>
									<span className="inline-flex items-center gap-1">
										<Lock className="size-3" aria-hidden />
										{m.CHANGE_DIFF_REDACTED}
									</span>
								</td>
							) : (
								<>
									<td className={`${CELL} break-all text-red-700 dark:text-red-400`}>{entry.before ?? m.CHANGE_DIFF_UNSET}</td>
									<td className={`${CELL} break-all text-emerald-700 dark:text-emerald-400`}>{entry.after ?? m.CHANGE_DIFF_UNSET}</td>
								</>
							)}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
