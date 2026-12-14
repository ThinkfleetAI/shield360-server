"use client";

// SHIELD: operator console — pieces every console screen shares: the header,
// the fetch helper, the load states and the severity pill.

import Link from "next/link";
import { Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

export type Loaded<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "failed"; message: string; mfa: boolean };

export async function opsFetch<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; message: string; mfa: boolean; status: number }> {
	const m = getMessage();
	try {
		const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
		const body = (await response.json().catch(() => null)) as { data?: T; err?: string; code?: string } | null;
		if (!response.ok || body?.data === undefined) return { ok: false, message: body?.err || m.OPS_LOAD_FAILED, mfa: body?.code === "mfa_required", status: response.status };
		return { ok: true, data: body.data };
	} catch {
		return { ok: false, message: m.OPS_LOAD_FAILED, mfa: false, status: 0 };
	}
}

export function OpsHeader({ current }: { current: "queue" | "customers" | "customer" }) {
	const m = getMessage();
	const tab = (href: string, active: boolean, label: string) => (
		<Link href={href} className={`rounded-md px-2.5 py-1 text-xs font-medium ${active ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-200 dark:text-stone-300 dark:hover:bg-stone-800"}`}>
			{label}
		</Link>
	);
	return (
		<header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-3 dark:border-stone-800 dark:bg-stone-900">
			<div className="flex items-center gap-2">
				<ShieldCheck className="h-4 w-4" />
				<span className="text-sm font-semibold">{m.OPS_TITLE}</span>
			</div>
			<nav className="flex items-center gap-1" aria-label={m.OPS_TITLE}>
				{tab("/ops", current === "queue", m.OPS_TAB_QUEUE)}
				{tab("/ops?view=customers", current === "customers" || current === "customer", m.OPS_TAB_CUSTOMERS)}
			</nav>
		</header>
	);
}

export function OpsLoadState({ loaded, onRetry }: { loaded: Loaded<unknown>; onRetry: () => void }) {
	const m = getMessage();
	if (loaded.state === "loading") {
		return (
			<div className="flex items-center gap-2 p-4 text-xs text-stone-500 dark:text-stone-400">
				<Loader2 className="h-3.5 w-3.5 animate-spin" />
				{m.OPS_LOADING}
			</div>
		);
	}
	if (loaded.state === "failed") {
		return (
			<div className="flex flex-wrap items-center gap-2 p-4 text-xs text-red-700 dark:text-red-300" role="alert">
				<span>{loaded.mfa ? m.OPS_MFA_REQUIRED : loaded.message}</span>
				<Button size="sm" variant="outline" className="h-7" onClick={onRetry}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	return null;
}

const SEVERITY_TONE: Record<string, string> = {
	critical: "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300",
	high: "border-orange-300 bg-orange-50 text-orange-800 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300",
	medium: "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300",
	low: "border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300",
	info: "border-stone-300 bg-stone-50 text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300",
};

export function SeverityPill({ severity }: { severity: string }) {
	const m = getMessage();
	return <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${SEVERITY_TONE[severity] ?? SEVERITY_TONE.info}`}>{m.OPS_SEVERITY[severity] ?? severity}</span>;
}
