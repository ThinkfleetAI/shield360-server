"use client";

/**
 * Where the usage goes, as a Sankey: person → tool → model by tokens or
 * responses, or person → application by hours. Filtered to one person, the
 * first column becomes their computers.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Layer, Rectangle, Sankey, Tooltip } from "recharts";
import { Maximize2, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import type { Subject } from "@/components/(playground)/collector/subject-filter";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
import { seriesColor } from "@/lib/ui/series-colors";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Measure = "tokens" | "responses" | "hours" | "visits";
type Column = "person" | "machine" | "tool" | "model" | "app" | "browser" | "site";

type Flow = {
	measure: Measure;
	columns: Column[];
	nodes: { name: string; column: Column }[];
	links: { source: number; target: number; value: number }[];
	total: number;
};

const OTHER = "Other";
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 4;
const ZOOM_STEP = 1.25;
/** The viewport grows with the chart up to this much of the window, then scrolls. */
const VIEWPORT_MAX = "75vh";
/** Vertical room per node in the busiest column, so labels never touch. */
const ROW_HEIGHT = 44;

const clampZoom = (value: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value));
const OTHER_COLOR = "#a8a29e";

/** Catch-all nodes: grey, so they never read as one more app or site. */
const CATCH_ALL = new Set([OTHER, "Outside a browser", "Sites not recorded", "Unknown"]);

function nodeColor(name: string) {
	return CATCH_ALL.has(name) ? OTHER_COLOR : seriesColor(name);
}

function amount(value: number, measure: Measure) {
	if (measure !== "hours") return formatCompactNumber(value);
	// Under an hour reads better in minutes than as "0.1 h".
	return value < 1 ? `${Math.max(1, Math.round(value * 60))} min` : `${Math.round(value * 10) / 10} h`;
}

export default function CollectorFlow({
	subject,
	onSubject,
}: {
	subject: Subject;
	onSubject: (next: Subject) => void;
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const flow = useFetchWrapper<Flow[]>();
	const [measure, setMeasure] = useState<Measure>("hours");
	const [zoom, setZoom] = useState(1);
	const viewport = useRef<HTMLDivElement>(null);
	const [viewportWidth, setViewportWidth] = useState(0);

	// The chart is laid out at the viewport's width times the zoom, so zooming
	// spreads nodes apart and keeps labels legible instead of magnifying pixels.
	useEffect(() => {
		const element = viewport.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) => setViewportWidth(entry.contentRect.width));
		observer.observe(element);
		return () => observer.disconnect();
		// The viewport only exists once there is a chart to show.
	}, [flow.data]);

	// Zoom about a point in the viewport, keeping what is under it in place.
	const zoomTo = useCallback((next: number, anchor?: { x: number; y: number }) => {
		const element = viewport.current;
		setZoom((current) => {
			const target = clampZoom(next);
			if (element && target !== current) {
				const ax = anchor?.x ?? element.clientWidth / 2;
				const ay = anchor?.y ?? element.clientHeight / 2;
				const ratio = target / current;
				requestAnimationFrame(() => {
					element.scrollLeft = (element.scrollLeft + ax) * ratio - ax;
					element.scrollTop = (element.scrollTop + ay) * ratio - ay;
				});
			}
			return target;
		});
	}, []);

	// Ctrl/Cmd + wheel (and trackpad pinch, which browsers report the same
	// way) zooms; a plain wheel scrolls as usual.
	useEffect(() => {
		const element = viewport.current;
		if (!element) return;
		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			const box = element.getBoundingClientRect();
			setZoom((current) => {
				const target = clampZoom(current * Math.exp(-event.deltaY * 0.002));
				const ax = event.clientX - box.left;
				const ay = event.clientY - box.top;
				const ratio = target / current;
				requestAnimationFrame(() => {
					element.scrollLeft = (element.scrollLeft + ax) * ratio - ax;
					element.scrollTop = (element.scrollTop + ay) * ratio - ay;
				});
				return target;
			});
		};
		element.addEventListener("wheel", onWheel, { passive: false });
		return () => element.removeEventListener("wheel", onWheel);
	}, [flow.data]);

	// Drag to pan. A drag that moved is not a click, so it does not also
	// filter the page to whatever node it ended on.
	const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
	const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0 || !viewport.current) return;
		drag.current = {
			x: event.clientX,
			y: event.clientY,
			left: viewport.current.scrollLeft,
			top: viewport.current.scrollTop,
			moved: false,
		};
	};
	const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
		const start = drag.current;
		const element = viewport.current;
		if (!start || !element) return;
		const dx = event.clientX - start.x;
		const dy = event.clientY - start.y;
		if (!start.moved && Math.hypot(dx, dy) < 4) return;
		start.moved = true;
		element.scrollLeft = start.left - dx;
		element.scrollTop = start.top - dy;
	};
	const endDrag = () => {
		// Let the click that follows pointerup see whether this was a drag.
		setTimeout(() => (drag.current = null), 0);
	};

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		flow.fireRequest({
			body: JSON.stringify({
				...getFilterParamsForDashboard(filter),
				userName: subject.userName,
				hostName: subject.hostName,
				measure,
			}),
			requestType: "POST",
			url: "/api/visibility/flow",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, subject.userName, subject.hostName, measure]);

	const data = Array.isArray(flow.data) ? flow.data[0] : undefined;

	const columnLabel: Record<Column, string> = {
		person: m.VISIBILITY_FLOW_COLUMN_PERSON,
		machine: m.VISIBILITY_FLOW_COLUMN_MACHINE,
		tool: m.VISIBILITY_FLOW_COLUMN_TOOL,
		model: m.VISIBILITY_FLOW_COLUMN_MODEL,
		app: m.VISIBILITY_FLOW_COLUMN_APP,
		browser: m.VISIBILITY_FLOW_COLUMN_BROWSER,
		// In the time view the last column holds AI models as well as websites.
		site: measure === "hours" ? m.VISIBILITY_FLOW_COLUMN_SITE_OR_MODEL : m.VISIBILITY_FLOW_COLUMN_SITE,
	};

	// Tall enough that the busiest column's labels do not overlap.
	const height = useMemo(() => {
		if (!data) return 360;
		const perColumn = new Map<Column, number>();
		for (const node of data.nodes) perColumn.set(node.column, (perColumn.get(node.column) || 0) + 1);
		return Math.max(480, Math.max(0, ...Array.from(perColumn.values())) * ROW_HEIGHT);
	}, [data]);
	const chartWidth = Math.max(320, Math.round((viewportWidth || 800) * zoom));
	const chartHeight = Math.round(height * zoom);

	const lastColumn = data?.columns[data.columns.length - 1];

	const pick = (node: { name: string; column: Column }) => {
		if (drag.current?.moved) return;
		if (node.name === OTHER || node.name === "Unknown") return;
		if (node.column === "person") onSubject({ ...subject, userName: node.name });
		else if (node.column === "machine") onSubject({ ...subject, hostName: node.name });
	};

	// recharts passes its render props untyped.
	const renderNode = (props: any) => {
		const { x, y, width, height: h, payload } = props;
		const node = payload as { name: string; column: Column; value: number };
		const last = node.column === lastColumn;
		// Anything in the right third labels leftwards, so text never runs off
		// the chart whichever column the layout put the node in.
		const labelLeft = last || x > chartWidth * 0.66;
		const clickable = (node.column === "person" || node.column === "machine") && node.name !== OTHER;
		return (
			<Layer key={`node-${props.index}`}>
				<Rectangle
					x={x}
					y={y}
					width={width}
					height={h}
					fill={nodeColor(node.name)}
					fillOpacity={0.9}
					radius={2}
					onClick={() => pick(node)}
					style={{ cursor: clickable ? "pointer" : "default" }}
				/>
				<text
					x={labelLeft ? x - 6 : x + width + 6}
					y={y + h / 2}
					textAnchor={labelLeft ? "end" : "start"}
					dominantBaseline="middle"
					className="fill-stone-700 text-xs dark:fill-stone-200"
					onClick={() => pick(node)}
					style={{ cursor: clickable ? "pointer" : "default" }}
				>
					{node.name} · {amount(node.value, data?.measure ?? measure)}
				</text>
			</Layer>
		);
	};

	// Links take the colour of the tool they pass through, or of what they
	// flow into when there is no tool column.
	const renderLink = (props: any) => {
		const { sourceX, targetX, sourceY, targetY, sourceControlX, targetControlX, linkWidth, payload } = props;
		const source = payload.source as { name: string; column: Column };
		const target = payload.target as { name: string; column: Column };
		const colorBy = source.column === "tool" ? source : target;
		return (
			<path
				key={`link-${props.index}`}
				d={`M${sourceX},${sourceY} C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
				fill="none"
				stroke={nodeColor(colorBy.name)}
				strokeOpacity={0.35}
				strokeWidth={Math.max(1, linkWidth)}
			/>
		);
	};

	const loading = pingStatus === "pending" || (!flow.isFetched && flow.isLoading);

	return (
		<Card>
			<CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0 pb-2">
				<div>
					<CardTitle className="text-sm font-medium">{m.VISIBILITY_FLOW_TITLE}</CardTitle>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.VISIBILITY_FLOW_NOTE}</p>
					{measure === "hours" && (
						<p className="text-xs text-amber-700 dark:text-amber-300">{m.VISIBILITY_FLOW_SITE_TIME_NOTE}</p>
					)}
				</div>
				<div className="flex items-center gap-2">
				<div className="flex items-center rounded-md border border-stone-200 dark:border-stone-800">
					<Button
						variant="ghost"
						size="xs"
						className="h-8 w-8 p-0"
						aria-label={m.VISIBILITY_FLOW_ZOOM_OUT}
						title={m.VISIBILITY_FLOW_ZOOM_OUT}
						disabled={zoom <= ZOOM_MIN}
						onClick={() => zoomTo(zoom / ZOOM_STEP)}
					>
						<Minus className="h-3.5 w-3.5" />
					</Button>
					<span className="w-12 text-center text-xs tabular-nums text-stone-600 dark:text-stone-300">
						{Math.round(zoom * 100)}%
					</span>
					<Button
						variant="ghost"
						size="xs"
						className="h-8 w-8 p-0"
						aria-label={m.VISIBILITY_FLOW_ZOOM_IN}
						title={m.VISIBILITY_FLOW_ZOOM_IN}
						disabled={zoom >= ZOOM_MAX}
						onClick={() => zoomTo(zoom * ZOOM_STEP)}
					>
						<Plus className="h-3.5 w-3.5" />
					</Button>
					<Button
						variant="ghost"
						size="xs"
						className="h-8 w-8 p-0"
						aria-label={m.VISIBILITY_FLOW_ZOOM_RESET}
						title={m.VISIBILITY_FLOW_ZOOM_RESET}
						disabled={zoom === 1}
						onClick={() => {
							setZoom(1);
							viewport.current?.scrollTo({ left: 0, top: 0 });
						}}
					>
						<Maximize2 className="h-3.5 w-3.5" />
					</Button>
				</div>
				<Select value={measure} onValueChange={(v) => setMeasure(v as Measure)}>
					<SelectTrigger className="h-8 w-[180px] text-xs">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="tokens">{m.VISIBILITY_FLOW_MEASURE_TOKENS}</SelectItem>
						<SelectItem value="responses">{m.VISIBILITY_FLOW_MEASURE_RESPONSES}</SelectItem>
						<SelectItem value="hours">{m.VISIBILITY_FLOW_MEASURE_HOURS}</SelectItem>
						<SelectItem value="visits">{m.VISIBILITY_FLOW_MEASURE_VISITS}</SelectItem>
					</SelectContent>
				</Select>
				</div>
			</CardHeader>
			<CardContent>
				{loading ? (
					<IntermediateState type="loading" classNames="h-60" />
				) : !data || data.links.length === 0 ? (
					<IntermediateState type="nodata" classNames="h-60" />
				) : (
					<>
						<div
							ref={viewport}
							className="relative cursor-grab overflow-auto rounded-md border border-stone-200 active:cursor-grabbing dark:border-stone-800"
							style={{ height: chartHeight + 32, maxHeight: VIEWPORT_MAX, touchAction: "none" }}
							onPointerDown={onPointerDown}
							onPointerMove={onPointerMove}
							onPointerUp={endDrag}
							onPointerLeave={endDrag}
						>
							{/* Column names ride along with the chart as it scrolls sideways. */}
							<div
								className="sticky top-0 z-10 flex justify-between bg-white/90 px-2 py-1 text-xs font-medium text-stone-500 dark:bg-stone-950/90 dark:text-stone-400"
								style={{ width: chartWidth }}
							>
								{data.columns.map((column) => (
									<span key={column}>{columnLabel[column]}</span>
								))}
							</div>
							<Sankey
									width={chartWidth}
									height={chartHeight}
									data={{ nodes: data.nodes, links: data.links }}
									node={renderNode}
									link={renderLink}
									nodePadding={24}
									nodeWidth={10}
									iterations={64}
									margin={{ top: 8, right: 8, bottom: 8, left: 8 }}
								>
									<Tooltip
										formatter={(value: number) => amount(value, data.measure)}
										labelClassName="dark:text-stone-700"
									/>
								</Sankey>
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}
