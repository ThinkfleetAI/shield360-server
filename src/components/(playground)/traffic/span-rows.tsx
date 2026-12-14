"use client";

import type { KeyboardEvent } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import getMessage from "@/constants/messages";
import { traceDetailHref } from "@/components/(playground)/agents/node-detail-links";
import type { SpanDetailSheetProps } from "@/components/(playground)/observability/span-detail-sheet";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { ModuleTeaser, useCrossModuleLock } from "@/components/module-teaser";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

// The span detail pulls in the whole trace view; load it when a row is opened.
const TelemetrySpanSheet = dynamic(() => import("@/components/(playground)/observability/span-detail-sheet"), {
	ssr: false,
	loading: () => null,
});

/** The span's telemetry (Developer's), read by the span detail sheet. */
export const SPAN_DETAIL_API = "/api/telemetry/request/span";

/**
 * The span detail sheet for a row of the traffic map. SHIELD: product
 * modules — the map is Security's, the span behind a row is Developer's
 * telemetry: without Developer the sheet opens on a teaser and reads nothing.
 */
export function SpanDetailSheet(props: SpanDetailSheetProps) {
	const m = getMessage();
	const locked = useCrossModuleLock(SPAN_DETAIL_API, "GET");
	if (!locked) return <TelemetrySpanSheet {...props} />;
	return (
		<Sheet modal={props.modal} open={!!props.spanId} onOpenChange={(open) => !open && props.onClose()}>
			<SheetContent className="w-full sm:max-w-md">
				<SheetTitle className="sr-only">{m.OBSERVABILITY_SPAN_DETAILS}</SheetTitle>
				<ModuleTeaser module={locked} what="span" className="mt-6" />
			</SheetContent>
		</Sheet>
	);
}

/** A row that opens the span detail. */
export const OPENABLE =
	"cursor-pointer hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500 dark:hover:bg-stone-900";

/** Row props that open `onOpen` on a click, Enter or Space. */
export function openable(label: string, onOpen: () => void) {
	return {
		role: "button" as const,
		tabIndex: 0,
		"aria-label": label,
		onClick: onOpen,
		onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
			if (e.target !== e.currentTarget) return;
			if (e.key === "Enter" || e.key === " ") {
				e.preventDefault();
				onOpen();
			}
		},
	};
}

/** The trace page, in a new tab, for anyone who wants the page rather than the sheet. */
export function NewTabLink({ spanId, from }: { spanId: string; from: string }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	return (
		<Link
			href={traceDetailHref(spanId, from, inWorkspace) ?? ""}
			target="_blank"
			rel="noopener noreferrer"
			title={m.LIVE_NODE_OPEN_TRACE_NEW_TAB}
			aria-label={m.LIVE_NODE_OPEN_TRACE_NEW_TAB}
			onClick={(e) => e.stopPropagation()}
			onKeyDown={(e) => e.stopPropagation()}
			className="inline-flex rounded-sm p-0.5 text-stone-400 hover:text-stone-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:hover:text-stone-200"
		>
			<ExternalLink className="h-3.5 w-3.5" />
		</Link>
	);
}

