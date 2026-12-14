"use client";

// Building blocks the Alerts screens share: the API helper, the states every
// list has (loading, forbidden, failed, empty), severity badges, and the key
// that changes when the project or environment does.

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { AlertsMeta } from "@/lib/alerts/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";

export class AlertsApiError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

export async function alertsApi<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		cache: "no-store",
		headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined),
	});
	const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
	if (!response.ok) throw new AlertsApiError(body.err || getMessage().ALERTS_LOAD_FAILED, response.status);
	return body.data as T;
}

/** Changes whenever the screen should read again: another project, environment or data source. */
export function useScopeKey(): string | null {
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const ping = useRootStore(getPingStatus);
	if (ping !== "success") return null;
	return `${project?.id || ""}|${environment || ""}`;
}

export type Load<T> =
	| { state: "loading" }
	| { state: "forbidden"; message: string }
	| { state: "error"; message: string }
	| { state: "ready"; data: T };

/** Loads `url` for the current scope; a later answer for an older scope is dropped. */
export function useAlertsData<T>(url: string | null): [Load<T>, () => void, (update: (current: T) => T) => void] {
	const scopeKey = useScopeKey();
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });
	const latest = useRef(0);

	const fetchNow = useCallback(() => {
		if (!url || scopeKey === null) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		alertsApi<T>(url)
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				const message = err instanceof Error ? err.message : getMessage().ALERTS_LOAD_FAILED;
				setLoad(err instanceof AlertsApiError && err.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [url, scopeKey]);

	useEffect(() => {
		fetchNow();
	}, [fetchNow]);

	const update = useCallback((fn: (current: T) => T) => {
		setLoad((current) => (current.state === "ready" ? { state: "ready", data: fn(current.data) } : current));
	}, []);

	return [load, fetchNow, update];
}

export function useAlertsMeta(): Load<AlertsMeta> {
	return useAlertsData<AlertsMeta>("/api/alerting/meta")[0];
}

export function Loading() {
	return (
		<div className="flex items-center justify-center gap-2 rounded-lg border border-stone-200 bg-white p-8 text-sm text-stone-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-400">
			<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
			{getMessage().ALERTS_LOADING}
		</div>
	);
}

export function Forbidden({ message }: { message?: string }) {
	return (
		<div className="flex items-start gap-2 rounded-lg border border-stone-200 bg-white p-4 text-sm text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">
			<Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
			<span>{message || getMessage().ALERTS_FORBIDDEN}</span>
		</div>
	);
}

export function Failed({ message, onRetry }: { message: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div
			role="alert"
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
		>
			<span className="flex items-center gap-2">
				<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
				{message || m.ALERTS_LOAD_FAILED}
			</span>
			<Button size="sm" variant="outline" onClick={onRetry}>
				{m.ALERTS_RETRY}
			</Button>
		</div>
	);
}

export function Empty({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
	return (
		<div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-stone-300 bg-white p-8 text-center text-sm text-stone-500 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-400">
			<p className="max-w-md">{children}</p>
			{action}
		</div>
	);
}

export function ReadOnlyNote() {
	return <p className="text-xs text-stone-500 dark:text-stone-400">{getMessage().ALERTS_READ_ONLY}</p>;
}

const SEVERITY_TONE: Record<string, string> = {
	critical: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	warning: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	info: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
};

export function severityLabel(severity: string): string {
	const m = getMessage();
	return severity === "critical" ? m.ALERT_SEVERITY_CRITICAL : severity === "warning" ? m.ALERT_SEVERITY_WARNING : m.ALERT_SEVERITY_INFO;
}

export function SeverityBadge({ severity }: { severity: string }) {
	return (
		<span className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${SEVERITY_TONE[severity] || SEVERITY_TONE.info}`}>
			{severityLabel(severity)}
		</span>
	);
}

export function Field({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
	return (
		<label className="block space-y-1 text-sm">
			<span className="font-medium text-stone-800 dark:text-stone-200">{label}</span>
			{children}
			{help ? <span className="block text-xs text-stone-500 dark:text-stone-400">{help}</span> : null}
		</label>
	);
}

export const SELECT_CLASSES =
	"h-9 w-full rounded-md border border-stone-200 bg-white px-2 text-sm text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100";
