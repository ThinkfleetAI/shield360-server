"use client";

import { useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import getMessage from "@/constants/messages";
import type { TrafficBucket } from "@/lib/platform/traffic/agent-traffic";

export interface TimeSelection {
	start: number;
	end: number;
}

interface TrafficTimelineProps {
	buckets: TrafficBucket[];
	bucketSeconds: number;
	selection: TimeSelection | null;
	onSelect: (selection: TimeSelection | null) => void;
	/** Where a replay has got to, drawn as a line across the bars. */
	playhead?: number;
}

const BAR_W = 10;
const HEIGHT = 56;

/**
 * Spans per bucket under the map, with errors in red. Dragging across it picks
 * a sub-window; the map then shows only that stretch, like narrowing a packet
 * capture to the seconds that matter.
 */
export default function TrafficTimeline({ buckets, bucketSeconds, selection, onSelect, playhead }: TrafficTimelineProps) {
	const m = getMessage();
	const ref = useRef<SVGSVGElement | null>(null);
	const [dragging, setDragging] = useState<{ from: number; to: number } | null>(null);
	const max = Math.max(1, ...buckets.map((b) => b.spans));
	const width = Math.max(1, buckets.length) * BAR_W;
	const step = bucketSeconds * 1000;

	const indexAt = (clientX: number) => {
		const rect = ref.current?.getBoundingClientRect();
		if (!rect || rect.width === 0) return 0;
		const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
		return Math.min(buckets.length - 1, Math.floor(ratio * buckets.length));
	};

	const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
		if (!buckets.length) return;
		event.currentTarget.setPointerCapture?.(event.pointerId);
		const i = indexAt(event.clientX);
		setDragging({ from: i, to: i });
	};
	const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
		if (!dragging) return;
		setDragging({ ...dragging, to: indexAt(event.clientX) });
	};
	const onPointerUp = () => {
		if (!dragging) return;
		const lo = Math.min(dragging.from, dragging.to);
		const hi = Math.max(dragging.from, dragging.to);
		setDragging(null);
		// A click without a drag clears the focus rather than picking one bar.
		if (lo === hi) {
			onSelect(null);
			return;
		}
		onSelect({ start: buckets[lo].t, end: buckets[hi].t + step });
	};

	const shaded = dragging
		? { lo: Math.min(dragging.from, dragging.to), hi: Math.max(dragging.from, dragging.to) }
		: selection
			? {
					lo: Math.max(0, buckets.findIndex((b) => b.t + step > selection.start)),
					hi: (() => {
						let hi = buckets.length - 1;
						while (hi > 0 && buckets[hi].t >= selection.end) hi -= 1;
						return hi;
					})(),
				}
			: null;

	return (
		<div className="space-y-1">
			<div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
				<span>{m.TRAFFIC_TIMELINE_LABEL}</span>
				<span>{m.TRAFFIC_TIMELINE_HINT}</span>
			</div>
			<svg
				ref={ref}
				role="img"
				aria-label={m.TRAFFIC_TIMELINE_LABEL}
				viewBox={`0 0 ${width} ${HEIGHT}`}
				preserveAspectRatio="none"
				className="h-14 w-full cursor-crosshair touch-none select-none rounded-md border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900"
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
			>
				{shaded ? (
					<rect
						x={shaded.lo * BAR_W}
						y={0}
						width={(shaded.hi - shaded.lo + 1) * BAR_W}
						height={HEIGHT}
						className="fill-emerald-500/15 dark:fill-emerald-400/15"
					/>
				) : null}
				{buckets.map((b, i) => {
					const h = (b.spans / max) * (HEIGHT - 6);
					const eh = b.spans ? (b.errors / b.spans) * h : 0;
					return (
						<g key={b.t}>
							<title>{`${new Date(b.t).toLocaleString()} · ${m.TRAFFIC_CALLS(b.spans)}${b.errors ? ` · ${m.TRAFFIC_ERRORS(b.errors)}` : ""}`}</title>
							<rect x={i * BAR_W + 1} y={HEIGHT - h} width={BAR_W - 2} height={h - eh} className="fill-stone-400 dark:fill-stone-600" />
							{eh > 0 ? <rect x={i * BAR_W + 1} y={HEIGHT - eh} width={BAR_W - 2} height={eh} className="fill-red-500 dark:fill-red-400" /> : null}
						</g>
					);
				})}
				{playhead !== undefined && buckets.length ? (
					<line
						x1={((playhead - buckets[0].t) / step) * BAR_W}
						x2={((playhead - buckets[0].t) / step) * BAR_W}
						y1={0}
						y2={HEIGHT}
						strokeWidth={2}
						vectorEffect="non-scaling-stroke"
						className="stroke-emerald-600 dark:stroke-emerald-400"
					/>
				) : null}
			</svg>
		</div>
	);
}
