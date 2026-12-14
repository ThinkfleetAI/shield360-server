"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ResizeablePanel } from "@/components/ui/resizeable-panel";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { TraceDetailView } from "./trace-detail-page";
import { useOwnPage } from "@/components/(playground)/workspaces/use-workspace-href";

const DETAIL_SHEET_CONTENT_CLASS =
	"right-2 top-2 bottom-2 flex h-auto w-auto max-w-none flex-col gap-0 border-0 bg-transparent p-0 shadow-none focus-visible:outline-hidden sm:max-w-none";

/** A row prev/next can step to: a span, and its trace when known. */
export interface SpanDetailNavigationRow {
	spanId: string;
	traceId?: string;
	/** The coding-agent session the row stands for, so a span that has not arrived can show the session instead. */
	sessionId?: string;
}

function ResizableTraceDetailSheet({ children }: { children: ReactNode }) {
	const [maxWidth, setMaxWidth] = useState(1200);
	const [defaultWidth, setDefaultWidth] = useState(880);

	useEffect(() => {
		const updateBounds = () => {
			const viewportWidth = window.innerWidth;
			const nextMaxWidth = Math.max(420, viewportWidth - 32);
			setMaxWidth(nextMaxWidth);
			setDefaultWidth(Math.min(Math.max(viewportWidth * 0.72, 900), nextMaxWidth));
		};
		updateBounds();
		window.addEventListener("resize", updateBounds);
		return () => window.removeEventListener("resize", updateBounds);
	}, []);

	return (
		<ResizeablePanel
			defaultWidth={defaultWidth}
			minWidth={420}
			maxWidth={maxWidth}
			handlePosition="left"
			className="h-full max-w-[calc(100vw-1rem)] rounded-md bg-white shadow-2xl dark:bg-stone-950"
			handleClassName="opacity-100 border-stone-300 bg-white dark:border-stone-700 dark:bg-stone-900"
		>
			<div className="flex h-full min-h-0 flex-col overflow-hidden">
				{children}
			</div>
		</ResizeablePanel>
	);
}

export interface SpanDetailSheetProps {
	/** The span to show; the sheet is closed while this is empty. */
	spanId: string | null;
	onClose: () => void;
	/** The list the span was opened from, for prev/next. */
	navigationRows?: SpanDetailNavigationRow[];
	navigationOffset?: number;
	/** Defaults to the number of `navigationRows` (when there are any), so prev/next stays in the list. */
	navigationTotal?: number;
	/** Prev/next moved to another row of the list. */
	onSpanChange?: (spanId: string) => void;
	/** Another span of the same trace was picked in the hierarchy. */
	onActiveSpanChange?: (spanId: string) => void;
	/**
	 * A modal sheet traps focus and scrolling, which it needs when it opens
	 * over another modal sheet; Esc then closes only this one.
	 */
	modal?: boolean;
}

/**
 * The span detail (`TraceDetailView`) in a resizable right-hand sheet, with
 * Full screen and Close. Reads the current project's telemetry, so only open
 * it for spans in the current project.
 */
export default function SpanDetailSheet({
	spanId,
	onClose,
	navigationRows,
	navigationOffset,
	navigationTotal,
	onSpanChange,
	onActiveSpanChange,
	modal = false,
}: SpanDetailSheetProps) {
	// SHIELD: workspace isolation — the full-screen trace is Engineering's page; in Security's copy the sheet is the detail.
	const ownPage = useOwnPage();
	const m = getMessage();
	const router = useRouter();
	const [activeSpanId, setActiveSpanId] = useState(spanId ?? "");

	useEffect(() => {
		setActiveSpanId(spanId ?? "");
	}, [spanId]);

	// A caller's own list is the whole list unless it says otherwise.
	const ownList = Boolean(navigationRows?.length);
	const fullScreenHref = (activeSpanId && ownPage(`/telemetry/traces/${activeSpanId}`)) || "";

	return (
		<Sheet modal={modal} open={!!spanId} onOpenChange={(open) => !open && onClose()}>
			<SheetContent
				side="right"
				className={DETAIL_SHEET_CONTENT_CLASS}
				displayOverlay={false}
				displayClose={false}
				aria-describedby={undefined}
			>
				<SheetTitle className="sr-only">{m.OBSERVABILITY_SPAN_DETAILS}</SheetTitle>
				<ResizableTraceDetailSheet>
					<div className="min-h-0 flex-1 overflow-hidden">
						{spanId ? (
							<TraceDetailView
								spanId={spanId}
								type="traces"
								variant="sheet"
								onSpanChange={(next) => {
									setActiveSpanId(next);
									onSpanChange?.(next);
								}}
								onActiveSpanChange={(next) => {
									setActiveSpanId(next);
									onActiveSpanChange?.(next);
								}}
								navigationRows={navigationRows}
								navigationOffset={navigationOffset ?? (ownList ? 0 : undefined)}
								navigationTotal={navigationTotal ?? (ownList ? navigationRows?.length : undefined)}
								extraActions={
									<>
										{fullScreenHref ? (
											<Button variant="outline" size="sm" className="h-7 gap-1.5" onClick={() => router.push(fullScreenHref)}>
												<Maximize2 className="h-3.5 w-3.5" />
												{m.OBSERVABILITY_FULL_SCREEN}
											</Button>
										) : null}
										<Button
											variant="outline"
											size="sm"
											className="h-7 w-7 border-stone-200 bg-white p-0 text-stone-600 hover:bg-stone-100 hover:text-stone-950 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-300 dark:hover:bg-stone-800 dark:hover:text-stone-50"
											onClick={onClose}
											title={m.OBSERVABILITY_CLOSE}
											aria-label={m.OBSERVABILITY_CLOSE}
										>
											<X className="h-4 w-4" />
										</Button>
									</>
								}
							/>
						) : null}
					</div>
				</ResizableTraceDetailSheet>
			</SheetContent>
		</Sheet>
	);
}
