"use client";

// SHIELD: service level objectives — formatting and the status badge the SLO
// screens share.

import getMessage from "@/constants/messages";
import type { SloStatus } from "@/lib/slo/shared";

export const SLO_STATUS_TONE: Record<SloStatus, string> = {
	healthy: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	at_risk: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300",
	breached: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
	no_data: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400",
};

/** A share as a percentage: 0.99912 → "99.912%". */
export function percentText(value: number | null | undefined, digits = 3): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return `${(value * 100).toLocaleString("en-US", { maximumFractionDigits: digits })}%`;
}

/** A burn rate: 2.5 → "2.5×". */
export function burnText(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	return `${value.toLocaleString("en-US", { maximumFractionDigits: value >= 10 ? 0 : 1 })}×`;
}

export function StatusBadge({ status }: { status: SloStatus }) {
	const m = getMessage();
	return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${SLO_STATUS_TONE[status]}`}>{m.SLO_STATUS_LABELS[status]}</span>;
}

/** A tone for the budget left: red when spent, amber when low. */
export function budgetTone(value: number | null | undefined): string {
	if (value === null || value === undefined) return "text-stone-500 dark:text-stone-400";
	if (value <= 0) return "text-red-600 dark:text-red-400";
	if (value < 0.25) return "text-amber-600 dark:text-amber-400";
	return "text-stone-900 dark:text-stone-100";
}
