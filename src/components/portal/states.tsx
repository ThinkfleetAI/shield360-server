"use client";

import type { ReactNode } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

// SHIELD: customer portal — the states every portal list and panel has.

export function PortalLoading({ label }: { label?: string }) {
	return (
		<div role="status" className="flex items-center gap-2 py-10 text-sm text-stone-500 dark:text-stone-400">
			<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
			{label || getMessage().PORTAL_LOADING}
		</div>
	);
}

export function PortalFailed({ message, onRetry }: { message: string; onRetry?: () => void }) {
	return (
		<div role="alert" className="flex flex-col items-start gap-3 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
			<div className="flex items-center gap-2">
				<AlertTriangle className="h-4 w-4" aria-hidden />
				{message}
			</div>
			{onRetry ? (
				<Button size="sm" variant="outline" onClick={onRetry}>
					{getMessage().PORTAL_RETRY}
				</Button>
			) : null}
		</div>
	);
}

export function PortalEmpty({ children, action }: { children: ReactNode; action?: ReactNode }) {
	return (
		<div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
			<div>{children}</div>
			{action}
		</div>
	);
}

export function PortalPanel({ title, description, actions, children }: { title: string; description?: string; actions?: ReactNode; children: ReactNode }) {
	return (
		<section className="rounded-lg border border-stone-200 bg-white p-5 dark:border-stone-800 dark:bg-stone-900">
			<div className="mb-4 flex flex-wrap items-start justify-between gap-3">
				<div>
					<h2 className="text-base font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
					{description ? <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{description}</p> : null}
				</div>
				{actions}
			</div>
			{children}
		</section>
	);
}

export function PortalField({ label, htmlFor, help, children }: { label: string; htmlFor: string; help?: string; children: ReactNode }) {
	return (
		<div className="flex flex-col gap-1.5">
			<label htmlFor={htmlFor} className="text-sm font-medium text-stone-800 dark:text-stone-200">
				{label}
			</label>
			{children}
			{help ? <p className="text-xs text-stone-500 dark:text-stone-400">{help}</p> : null}
		</div>
	);
}

export const PORTAL_SELECT =
	"h-9 w-full rounded-md border border-stone-300 bg-white px-2 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";

export function CodeLine({ value, onCopy }: { value: string; onCopy: () => void }) {
	return (
		<div className="flex items-start gap-2">
			<pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-stone-100 px-3 py-2 font-mono text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200">{value}</pre>
			<Button size="sm" variant="outline" onClick={onCopy}>
				{getMessage().PORTAL_COPY}
			</Button>
		</div>
	);
}
