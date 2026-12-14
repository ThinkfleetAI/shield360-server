"use client";

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { describeSpan, panWindow, windowAtPresent, type TimeWindow } from "@/helpers/client/window-pan";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";

// Moving the page's window through time from the chart.
//
// The window is the page's, not the chart's: every figure above the chart is
// for the same window, so sliding it slides them all and the header's dates
// follow. A step moves a whole window; a sideways scroll on the chart moves a
// quarter of one, so a trackpad can walk back a day in a few strokes. The
// window never moves past the present.

const SCROLL_FRACTION = 0.25;
const SCROLL_THRESHOLD_PX = 120;
const SCROLL_SETTLE_MS = 300;

export function useWindowPan() {
	const filter = useRootStore(getFilterDetails);
	const updateFilter = useRootStore(getUpdateFilter);

	const window = useMemo<TimeWindow | null>(() => {
		const start = new Date(filter.timeLimit.start as unknown as string);
		const end = new Date(filter.timeLimit.end as unknown as string);
		if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
		return { start, end };
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	const pan = useCallback(
		(fraction: number) => {
			if (!window) return;
			const next = panWindow(window, fraction);
			if (next.end.getTime() === window.end.getTime()) return;
			updateFilter("timeLimit.type", "CUSTOM", { start: next.start, end: next.end });
		},
		[window, updateFilter]
	);

	return { window, pan, atPresent: window ? windowAtPresent(window) : true };
}

export function WindowPanButtons() {
	const m = getMessage();
	const { window, pan, atPresent } = useWindowPan();
	if (!window) return null;
	const span = describeSpan(window);
	return (
		<div className="flex items-center gap-1" role="group" aria-label={m.SPEND_REPORT_PAN_HINT}>
			<Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => pan(-1)} title={m.SPEND_REPORT_PAN_EARLIER_TITLE(span)}>
				<ChevronLeft className="h-3.5 w-3.5" />
				<span className="ml-1 text-xs">{m.SPEND_REPORT_PAN_EARLIER}</span>
			</Button>
			<Button
				size="sm"
				variant="ghost"
				className="h-7 px-2"
				onClick={() => pan(1)}
				disabled={atPresent}
				title={atPresent ? m.SPEND_REPORT_PAN_NOW : m.SPEND_REPORT_PAN_LATER_TITLE(span)}
			>
				<span className="mr-1 text-xs">{m.SPEND_REPORT_PAN_LATER}</span>
				<ChevronRight className="h-3.5 w-3.5" />
			</Button>
		</div>
	);
}

/**
 * Wraps a chart so a sideways scroll on it slides the window: one quarter
 * of a window per gesture, however long the fling. The listener is attached
 * by hand because React registers wheel listeners as passive, and a passive
 * listener cannot stop the browser from also scrolling the page sideways.
 */
export function WindowPanSurface({ children, className = "" }: { children: ReactNode; className?: string }) {
	const { pan } = useWindowPan();
	const surface = useRef<HTMLDivElement | null>(null);
	const accumulated = useRef(0);
	const cooling = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		const element = surface.current;
		if (!element) return;
		const onWheel = (event: globalThis.WheelEvent) => {
			// Only a sideways gesture: a vertical scroll is the page scrolling.
			if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
			event.preventDefault();
			if (cooling.current) return;
			accumulated.current += event.deltaX;
			if (Math.abs(accumulated.current) < SCROLL_THRESHOLD_PX) return;
			// Scrolling right (positive deltaX) reveals what is to the right:
			// later. Left reveals earlier.
			const direction = accumulated.current > 0 ? 1 : -1;
			accumulated.current = 0;
			cooling.current = setTimeout(() => {
				cooling.current = null;
				accumulated.current = 0;
			}, SCROLL_SETTLE_MS);
			pan(direction * SCROLL_FRACTION);
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => {
			element.removeEventListener("wheel", onWheel);
			if (cooling.current) clearTimeout(cooling.current);
			cooling.current = null;
		};
	}, [pan]);

	return (
		<div ref={surface} className={className}>
			{children}
		</div>
	);
}
