"use client";

// SHIELD: activity provenance — how values read on screen. Every word comes
// from the messages file.

import getMessage from "@/constants/messages";

export function actionTypeLabel(value: string): string {
	return getMessage().PROVENANCE_ACTION_TYPE_LABELS[value] || value || "—";
}

export function resultLabel(value: string): string {
	return getMessage().PROVENANCE_RESULT_LABELS[value] || value || "—";
}

export function privilegeLabel(value: string): string {
	return getMessage().PROVENANCE_PRIVILEGE_LABELS[value] || value || "—";
}

export function privilegeReasonLabel(value: string): string {
	return getMessage().PROVENANCE_PRIVILEGE_REASON_LABELS[value] || value;
}

export function decisionLabel(value: string): string {
	return getMessage().PROVENANCE_DECISION_LABELS[value] || value || "—";
}

export function sourceLabel(value: string): string {
	return getMessage().PROVENANCE_SOURCE_LABELS[value] || value || "—";
}

export function hopTypeLabel(value: string): string {
	return getMessage().PROVENANCE_HOP_LABELS[value] || value;
}

export function approvalLabel(value: string): string {
	return getMessage().PROVENANCE_APPROVAL_LABELS[value] || value || "—";
}

const RESULT_TONE: Record<string, string> = {
	success: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	failure: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	denied: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	unknown: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
};

const PRIVILEGE_TONE: Record<string, string> = {
	standard: "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300",
	elevated: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	admin: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	root: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
};

const PILL = "inline-flex items-center rounded-sm px-1.5 py-0.5 text-xs font-medium";

export function ResultBadge({ value }: { value: string }) {
	return <span className={`${PILL} ${RESULT_TONE[value] || RESULT_TONE.unknown}`}>{resultLabel(value)}</span>;
}

export function PrivilegeBadge({ value }: { value: string }) {
	return <span className={`${PILL} ${PRIVILEGE_TONE[value] || PRIVILEGE_TONE.standard}`}>{privilegeLabel(value)}</span>;
}

/** Money as a reviewer reads it: small amounts keep their cents' fractions. */
export function usd(value: number | null | undefined): string {
	if (value === null || value === undefined || !Number.isFinite(value)) return "—";
	if (value === 0) return "$0";
	if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
	return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The most telling part of a target, in one line. */
export function targetSummary(t: {
	kind: string;
	host: string;
	resource: string;
	database: string;
	cloudProvider: string;
	cloudAccount: string;
	k8sContext: string;
	k8sNamespace: string;
	gitRemote: string;
	pathCategory: string;
}): string {
	const parts: string[] = [];
	if (t.cloudProvider) parts.push([t.cloudProvider, t.cloudAccount].filter(Boolean).join(":"));
	if (t.k8sContext || t.k8sNamespace) parts.push([t.k8sContext, t.k8sNamespace].filter(Boolean).join("/"));
	if (t.gitRemote) parts.push(t.gitRemote);
	if (t.host && !t.gitRemote) parts.push(t.host);
	if (t.database) parts.push(t.database);
	if (t.resource) parts.push(t.resource);
	if (!parts.length && t.pathCategory) parts.push(getMessage().PROVENANCE_PATH_CATEGORY_LABELS[t.pathCategory] || t.pathCategory);
	return parts.join(" · ") || "—";
}
