"use client";

/**
 * SHIELD: building blocks the Internal audits and Management review pages
 * share: status badges, a compact select, the members' names, and the
 * read-only line shown to a role that cannot change anything.
 */

import { Lock } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";

const BADGE = "inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";
const TONES = {
	neutral: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	active: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	done: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	warn: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	bad: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
	return <span className={`${BADGE} ${TONES[tone]}`}>{children}</span>;
}

const AUDIT_TONE: Record<string, Tone> = { planned: "neutral", in_progress: "active", reported: "done" };
const REVIEW_TONE: Record<string, Tone> = { draft: "neutral", held: "active", signed_off: "done" };
const CONCLUSION_TONE: Record<string, Tone> = { conforms: "done", minor_nc: "warn", major_nc: "bad", observation: "active", not_audited: "neutral" };
const ACTION_TONE: Record<string, Tone> = { open: "warn", in_progress: "active", done: "done", cancelled: "neutral" };

export const AuditStatusBadge = ({ status }: { status: string }) => <Badge tone={AUDIT_TONE[status] ?? "neutral"}>{getMessage().AUDIT_STATUS_LABELS[status] ?? status}</Badge>;
export const ReviewStatusBadge = ({ status }: { status: string }) => <Badge tone={REVIEW_TONE[status] ?? "neutral"}>{getMessage().REVIEW_STATUS_LABELS[status] ?? status}</Badge>;
export const ConclusionBadge = ({ conclusion }: { conclusion: string }) => <Badge tone={CONCLUSION_TONE[conclusion] ?? "neutral"}>{getMessage().CONCLUSION_LABELS[conclusion] ?? conclusion}</Badge>;
export const ActionStatusBadge = ({ status }: { status: string }) => <Badge tone={ACTION_TONE[status] ?? "neutral"}>{getMessage().REVIEW_ACTION_STATUS_LABELS[status] ?? status}</Badge>;

/** A yyyy-mm-dd day, shown in the reader's words. */
export const showDay = (value: string | null | undefined) => (value ? formatDateTime(`${value.slice(0, 10)}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" } as Intl.DateTimeFormatOptions) : "");
/** A moment, shown as its day. */
export const showMoment = (value: string | null | undefined) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "");

/** A compact select over fixed options. */
export function Choice({
	id,
	value,
	options,
	onChange,
	disabled,
	label,
	className = "h-8 w-[180px] text-xs",
}: {
	id?: string;
	value: string;
	options: { value: string; label: string }[];
	onChange: (value: string) => void;
	disabled?: boolean;
	label: string;
	className?: string;
}) {
	return (
		<Select value={value} onValueChange={onChange} disabled={disabled}>
			<SelectTrigger id={id} className={className} aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

/** A member's name when the members are known (only to roles that may change things); otherwise their user id. */
export const memberName = (members: { id: string; name: string }[], id: string | null) => (id ? members.find((u) => u.id === id)?.name ?? getMessage().MS_MEMBER_UNRESOLVED : "");

export function ReadOnlyNote() {
	return (
		<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
			<Lock className="h-3.5 w-3.5" />
			{getMessage().MS_READ_ONLY}
		</p>
	);
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
			<p>{message}</p>
			{onRetry ? (
				<button type="button" onClick={onRetry} className="mt-2 rounded-md border border-red-300 px-2 py-1 text-xs font-medium hover:bg-red-100 dark:border-red-800 dark:hover:bg-red-900/40">
					{m.CONTROLS_RETRY}
				</button>
			) : null}
		</div>
	);
}

/** One labelled piece of recorded text; nothing when it is empty. */
export function Recorded({ label, value }: { label: string; value: string }) {
	if (!value) return null;
	return (
		<div className="flex flex-col gap-0.5">
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			<p className="whitespace-pre-wrap text-sm text-stone-800 dark:text-stone-200">{value}</p>
		</div>
	);
}
