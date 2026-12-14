"use client";

// SHIELD: Command center — the small pieces every part of the page shares:
// badges, empty and loading states, and how numbers and times are shown.

import { Loader2 } from "lucide-react";
import getMessage from "@/constants/messages";
import type { CommandGuardProtection, CommandRuntimeProtection, CommandSeverity } from "@/lib/command/shared";

/** Where a row opens: its project and environment first, then the path. */
export type CommandOpen = (target: { projectId: string; environment: string; databaseConfigId: string }, path: string) => void;

export const LINK = "text-left font-medium text-sky-700 hover:underline dark:text-sky-400";
export const MUTED = "text-sm text-stone-500 dark:text-stone-400";
export const NUM = "text-right tabular-nums";

export const count = (value: number | null | undefined) => (value === null || value === undefined ? "—" : value.toLocaleString());
export const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

const BADGE = "inline-flex items-center whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const ROSE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300";
const AMBER = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300";
const EMERALD = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300";
const STONE = "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

const SEVERITY_TONE: Record<CommandSeverity, string> = { critical: ROSE, warning: AMBER, info: STONE };
const RUNTIME_TONE: Record<CommandRuntimeProtection, string> = { blocking: EMERALD, monitoring: AMBER, off: ROSE, not_reporting: ROSE };
const GUARD_TONE: Record<CommandGuardProtection, string> = { enforcing: EMERALD, not_enforcing: AMBER, not_reporting: STONE };

export function SeverityBadge({ severity }: { severity: CommandSeverity }) {
	return <span className={`${BADGE} ${SEVERITY_TONE[severity]}`}>{getMessage().COMMAND_VIEW_SEVERITY_LABELS[severity]}</span>;
}

export function RuntimeBadge({ status }: { status: CommandRuntimeProtection }) {
	return <span className={`${BADGE} ${RUNTIME_TONE[status]}`}>{getMessage().COMMAND_VIEW_RUNTIME_LABELS[status]}</span>;
}

export function GuardBadge({ status }: { status: CommandGuardProtection }) {
	return <span className={`${BADGE} ${GUARD_TONE[status]}`}>{getMessage().COMMAND_VIEW_GUARD_LABELS[status]}</span>;
}

export function Empty({ text }: { text: string }) {
	return <p className={MUTED}>{text}</p>;
}

export function Loading() {
	return (
		<div role="status" className={`flex items-center gap-2 ${MUTED}`}>
			<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
			{getMessage().COMMAND_VIEW_UPDATING}
		</div>
	);
}
