"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

/** The plain sentence a tab opens with, with its loading and error states. */
export default function StatusLine({ loading, failed, retry, children }: { loading: boolean; failed: boolean; retry: () => void; children: ReactNode }) {
	const m = getMessage();
	if (failed) {
		return (
			<div role="status" className="flex w-full max-w-4xl items-center justify-between gap-3 text-sm text-red-600 dark:text-red-400">
				<span>{m.WAF_RASP_STATUS_LOAD_FAILED}</span>
				<Button size="sm" variant="outline" onClick={retry}>
					{m.EDGE_RETRY}
				</Button>
			</div>
		);
	}
	if (loading) return <div role="status" aria-label={m.WAF_RASP_STATUS_LOADING} className="h-10 w-full max-w-4xl animate-pulse bg-stone-100 dark:bg-stone-900" />;
	return (
		<div role="status" className="w-full max-w-4xl space-y-1 rounded-md border border-stone-200 px-3 py-2 text-sm text-stone-800 dark:border-stone-800 dark:text-stone-200">
			{children}
		</div>
	);
}
