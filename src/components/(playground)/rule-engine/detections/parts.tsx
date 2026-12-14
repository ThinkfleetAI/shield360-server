"use client";

/**
 * SHIELD: what the detection screens share — the API helper, the kind and
 * status badges, and how a time and a match's group are shown.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useScopeKey } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import type { SignalSummary } from "@/lib/platform/detections/signals";
import type { DetectionMatch, DetectionRuleView } from "@/lib/platform/detections/types";
import { getRequestHeaders } from "@/utils/api";

export class DetectionApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly detail?: { code?: string; path?: string }
	) {
		super(message);
	}
}

export async function detectionApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string; detail?: { code?: string; path?: string } };
	if (!response.ok) throw new DetectionApiError(body.err || getMessage().DETECTION_LOAD_FAILED, response.status, body.detail);
	return body.data as T;
}

/**
 * SHIELD: change control — a change to a rule. `submitted` when the
 * organisation requires approval and the change now waits for it (202):
 * nothing was saved yet, and `data` is null.
 */
export async function detectionChange<T>(url: string, init: RequestInit): Promise<{ data: T | null; submitted: boolean }> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string; detail?: { code?: string; path?: string }; submittedForApproval?: boolean };
	if (!response.ok) throw new DetectionApiError(body.err || getMessage().DETECTION_LOAD_FAILED, response.status, body.detail);
	const submitted = response.status === 202 || body.submittedForApproval === true;
	return { data: submitted ? null : ((body.data ?? null) as T | null), submitted };
}

type Load<T> = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: T };

/** Loads `url` for the current project and environment; an answer for an older scope is dropped. */
export function useDetectionData<T>(url: string | null): [Load<T>, () => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);
	const fetchNow = useCallback(() => {
		if (!url || scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		detectionApi<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().DETECTION_LOAD_FAILED;
				setLoad(err instanceof DetectionApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url, scopeKey]);
	useEffect(() => {
		fetchNow();
	}, [fetchNow]);
	return [load, fetchNow];
}

export type SignalOption = SignalSummary & { allowed: boolean };
// SHIELD: agent containment — canContain: may turn on containment (presentation; the server checks it).
export type DetectionList = { rules: DetectionRuleView[]; signals: SignalOption[]; canManage: boolean; canContain?: boolean };

/** "match" for the rule engine's per-request rules, else the detection's kind. */
export type RuleKindKey = "match" | DetectionRuleView["kind"];

const KIND_TONE: Record<RuleKindKey, string> = {
	match: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-200 dark:ring-stone-700",
	threshold: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	baseline: "bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900",
	sequence: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	first_seen: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	absence: "bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900",
};

export function KindBadge({ kind }: { kind: RuleKindKey }) {
	const m = getMessage();
	return (
		<span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${KIND_TONE[kind] || KIND_TONE.match}`}>
			{kind === "match" ? m.DETECTION_KIND_MATCH : m.DETECTION_KIND_LABELS[kind] || kind}
		</span>
	);
}

export function StatusDot({ on, label }: { on: boolean; label: string }) {
	return (
		<span className="inline-flex items-center gap-1.5 text-xs text-stone-600 dark:text-stone-300">
			<span className={`h-2 w-2 rounded-full ${on ? "bg-emerald-500" : "bg-stone-300 dark:bg-stone-600"}`} aria-hidden />
			{label}
		</span>
	);
}

export function when(value: string | null | undefined): string {
	if (!value) return getMessage().DETECTION_NEVER;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? getMessage().DETECTION_NEVER : date.toLocaleString();
}

export const signalLabel = (key: string) => getMessage().DETECTION_SIGNAL_LABELS[key] || key;
export const dimensionLabel = (key: string) => getMessage().DETECTION_DIMENSION_LABELS[key] || key;
export const fieldLabel = (key: string) => getMessage().DETECTION_FIELD_LABELS[key] || key;
export const measureLabel = (key: string) => getMessage().DETECTION_MEASURE_LABELS[key] || key;

export function matchGroup(match: DetectionMatch): string {
	if (!match.parts.length) return getMessage().DETECTION_GROUP_ALL;
	return match.parts.map((p) => `${dimensionLabel(p.dimension)}: ${p.value}`).join(" · ");
}

export const TABLE_CLASSES = "w-full text-left text-sm";
export const TH_CLASSES = "px-3 py-2 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400";
export const TD_CLASSES = "px-3 py-2 align-top text-stone-700 dark:text-stone-300";
export const ROW_CLASSES = "border-t border-stone-200 dark:border-stone-800";
