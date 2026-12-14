"use client";

import { createContext, useContext, type ReactNode } from "react";
import { Eye } from "lucide-react";
import getMessage from "@/constants/messages";
import type { DemoSnapshot } from "@/lib/demo/snapshot";

// SHIELD: demo — the persistent notice across the app shell while somebody is
// in the read-only demo organisation. Renders nothing anywhere else.

const DemoContext = createContext<DemoSnapshot | null>(null);

export function DemoProvider({ snapshot, children }: { snapshot: DemoSnapshot | null; children: ReactNode }) {
	return <DemoContext.Provider value={snapshot}>{children}</DemoContext.Provider>;
}

export function useDemoSnapshot() {
	return useContext(DemoContext);
}

export default function DemoBanner() {
	const snapshot = useDemoSnapshot();
	if (!snapshot) return null;
	const m = getMessage();

	return (
		<div
			role="status"
			data-testid="demo-banner"
			className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-2 text-[13px] text-sky-900 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-200"
		>
			<Eye className="h-4 w-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">
				<strong className="font-semibold">{m.DEMO_BANNER_LABEL}</strong> {m.DEMO_BANNER_TEXT}
			</span>
			<a href={snapshot.signUpUrl} className="shrink-0 font-medium underline underline-offset-2">
				{m.DEMO_BANNER_CTA}
			</a>
		</div>
	);
}
