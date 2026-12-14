"use client";

import type { ReactNode } from "react";
import getMessage from "@/constants/messages";
import type { AccessRecord, Authorization, DataClass, DictionaryTable } from "@/lib/platform/data-gateway/types";

// SHIELD: agent data gateway — what the page's parts share.

export type AgentOption = { id: string; name: string; description: string };

export type GatewayView = {
	dictionary: DictionaryTable[];
	authorizations: Authorization[];
	agents: AgentOption[];
	access: AccessRecord[];
	canManage: boolean;
};

export const SELECT_CLASSES =
	"h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";

export const SECTION_CLASSES = "flex flex-col gap-3 rounded-md border border-stone-200 p-4 dark:border-stone-800";

export const MUTED = "text-xs text-stone-500 dark:text-stone-400";

const CLASS_TONES: Record<DataClass, string> = {
	public: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300",
	internal: "border-stone-200 bg-stone-100 text-stone-700 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-200",
	customer: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-200",
	pii: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
	financial: "border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-900 dark:bg-violet-950 dark:text-violet-200",
	secret: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
};

export function ClassChip({ dataClass }: { dataClass: DataClass }) {
	const m = getMessage();
	return (
		<span className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${CLASS_TONES[dataClass]}`}>
			{m.DATA_GATEWAY_CLASS_LABELS[dataClass] ?? dataClass}
		</span>
	);
}

export function Chip({ children, tone = "neutral", title }: { children: ReactNode; tone?: "neutral" | "ok" | "warn" | "bad"; title?: string }) {
	const tones = {
		neutral: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300",
		ok: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
		warn: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
		bad: "border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
	};
	return (
		<span title={title} className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>
			{children}
		</span>
	);
}

/** Calls one of the gateway's routes; resolves to its data or throws its message. */
export async function callGateway<T>(path: string, init?: RequestInit): Promise<T> {
	const res = await fetch(path, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...(init?.headers || {}) } });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().DATA_GATEWAY_SAVE_FAILED);
	return body.data as T;
}
