"use client";

/**
 * SHIELD: investigation detail pages — the small pieces the tabs share: a
 * time in UTC and the viewer's own zone, tone classes, section frames.
 */

import getMessage from "@/constants/messages";
import type { FactTone } from "@/lib/investigation/shared";
import type { Severity } from "@/lib/investigation/template";
import { cn } from "@/lib/utils";

export const SECTION = "flex flex-col gap-2 rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900";
export const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
export const MUTED = "text-xs text-stone-500 dark:text-stone-400";
export const LINK = "text-sky-700 hover:underline dark:text-sky-400";
export const CHIP = "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";

export const TONE: Record<FactTone, string> = {
	danger: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	warn: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	ok: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	neutral: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

export const SEVERITY_TONE: Record<Severity, FactTone> = { critical: "danger", high: "danger", medium: "warn", low: "neutral", info: "neutral" };

/** "2026-12-01 14:03:22 UTC", or "" for a time that cannot be read. */
export function utcText(iso: string | null | undefined): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	return `${d.toISOString().slice(0, 19).replace("T", " ")} UTC`;
}

/** The time in the viewer's zone, with UTC beside it (and in the tooltip). */
export function DualTime({ iso, compact = false }: { iso: string | null | undefined; compact?: boolean }) {
	const m = getMessage();
	const utc = utcText(iso);
	if (!iso || !utc) return <span className="text-stone-400 dark:text-stone-500">{m.INVT_NOT_KNOWN}</span>;
	const local = new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
	return (
		<time dateTime={iso} title={utc} className={cn("tabular-nums", compact ? "" : "flex flex-col")}>
			<span>{local}</span>
			{compact ? null : <span className="text-xs text-stone-500 dark:text-stone-400">{utc}</span>}
		</time>
	);
}

export function Chip({ tone, children }: { tone: FactTone; children: React.ReactNode }) {
	return <span className={cn(CHIP, TONE[tone])}>{children}</span>;
}
