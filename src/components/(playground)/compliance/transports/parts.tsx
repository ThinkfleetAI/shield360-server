"use client";

// SHIELD: transports — building blocks the screens share.

import getMessage from "@/constants/messages";
import type { ArtifactType, TransportStatus } from "@/lib/platform/governance/transports/types";

export type EnvironmentOption = { databaseConfigId: string; environment: string; name: string };

const BADGE = "inline-flex w-fit shrink-0 whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";
const STATUS_TONE: Record<TransportStatus, string> = {
	draft: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	submitted: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	approved: "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300",
	rejected: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	released: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	rolled_back: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
};

export function TransportStatusBadge({ status }: { status: TransportStatus }) {
	const m = getMessage();
	return (
		<span className={`${BADGE} ${STATUS_TONE[status] || STATUS_TONE.draft}`} data-testid="transport-status">
			{m.TRANSPORT_STATUS_LABELS[status] || status}
		</span>
	);
}

export function ArtifactTypeBadge({ type }: { type: ArtifactType }) {
	const m = getMessage();
	return <span className={`${BADGE} bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300`}>{m.TRANSPORT_ARTIFACT_TYPE_LABELS[type] || type}</span>;
}

export function StepError({ err }: { err: string }) {
	if (!err) return null;
	return (
		<p role="alert" className="text-xs text-red-700 dark:text-red-400">
			{err}
		</p>
	);
}

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 });
export const formatMoney = (value: number) => money.format(value);
export const formatPerCall = (value: number) => cents.format(value);
