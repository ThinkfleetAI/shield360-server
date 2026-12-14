"use client";

import type { ReactNode } from "react";
import getMessage from "@/constants/messages";

export function StatusBadge({ status }: { status: string }) {
	const m = getMessage();
	return status === "closed" ? (
		<span className="inline-flex rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600 ring-1 ring-inset ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700">
			{m.EDISCOVERY_STATUS(status)}
		</span>
	) : (
		<span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900">
			{m.EDISCOVERY_STATUS(status)}
		</span>
	);
}

export function Field({ label, optional, children }: { label: string; optional?: boolean; children: ReactNode }) {
	return (
		<label className="block space-y-1 text-sm">
			<span className="font-medium text-stone-800 dark:text-stone-200">
				{label} {optional ? <span className="font-normal text-stone-500">{getMessage().EDISCOVERY_OPTIONAL}</span> : null}
			</span>
			{children}
		</label>
	);
}

