"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { LayoutGrid, type LucideIcon } from "lucide-react";
import getMessage from "@/constants/messages";
import { clampZoom, usePinch, wheelFactor, zoomKey, ZoomControls, ZOOM_STEP } from "@/components/common/map-zoom";
import { edgePath, edgeWidth, layoutBounds, nodeRadius, type Point } from "@/lib/platform/traffic/layout";
import { KIND_ICON, KIND_STYLE, SELF_STYLE, type TrafficCanvasKind } from "./traffic-kinds";

export interface TrafficCanvasNode {
	id: string;
	kind: TrafficCanvasKind;
	label: string;
	title: string;
	calls: number;
	errors: number;
	/** Overrides the kind's icon, e.g. a computer's OS. */
	icon?: LucideIcon;
	/** Violations on this node; drawn as a red badge. */
	alerts?: number;
}

export interface TrafficCanvasEdge {
	id: string;
	from: string;
	to: string;
	kind: TrafficCanvasKind;
	calls: number;
	errors: number;
	title: string;
	/** Violations on this connection; drawn red and dashed. */
	alerts?: number;
}

interface TrafficCanvasProps {
	nodes: TrafficCanvasNode[];
	edges: TrafficCanvasEdge[];
	positions: Map<string, Point>;
	selectedId?: string | null;
	onSelectNode?: (id: string) => void;
	onSelectEdge?: (id: string) => void;
	/**
	 * SHIELD: clear the highlight — a click on empty space (not the end of a
	 * pan) or Esc on the map. The page also clears when the selected node or
	 * connection is clicked again.
	 */
	onClearSelection?: () => void;
	/** Edges with fresh calls since the last refresh; drawn with moving dots. */
	pulses?: Set<string>;
	/** Nodes that appeared since the last refresh; drawn with a halo. */
	fresh?: Set<string>;
	minHeightPx?: number;
	/** Double-click on a node: open everything about it. */
	onOpenNode?: (id: string) => void;
	/**
	 * Where dragged node positions are remembered in this browser. Without it,
	 * nodes can still be dragged but reset on reload.
	 */
	layoutKey?: string;
}

type Overrides = Record<string, { x: number; y: number }>;

const LAYOUT_STORAGE_PREFIX = "shield360.traffic.layout.";

function loadOverrides(key?: string): Overrides {
	if (!key) return {};
	try {
		const raw = window.localStorage.getItem(LAYOUT_STORAGE_PREFIX + key);
		const parsed = raw ? JSON.parse(raw) : {};
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

function saveOverrides(key: string | undefined, overrides: Overrides) {
	if (!key) return;
	try {
		if (Object.keys(overrides).length) window.localStorage.setItem(LAYOUT_STORAGE_PREFIX + key, JSON.stringify(overrides));
		else window.localStorage.removeItem(LAYOUT_STORAGE_PREFIX + key);
	} catch {
		// Storage can be unavailable (private windows); positions then last the session.
	}
}

type Drag =
	| { mode: "pan"; x: number; y: number; vx: number; vy: number; moved: boolean }
	| { mode: "node"; id: string; x: number; y: number; px: number; py: number; moved: boolean };

const LABEL_MAX = 26;

function truncate(label: string) {
	return label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX - 1)}…` : label;
}

function usePrefersReducedMotion() {
	const [reduced, setReduced] = useState(false);
	useEffect(() => {
		if (typeof window === "undefined" || !window.matchMedia) return;
		const query = window.matchMedia("(prefers-reduced-motion: reduce)");
		setReduced(query.matches);
		const onChange = () => setReduced(query.matches);
		query.addEventListener?.("change", onChange);
		return () => query.removeEventListener?.("change", onChange);
	}, []);
	return reduced;
}

function activate(handler: () => void) {
	return (event: ReactKeyboardEvent) => {
		if (event.key === "Enter" || event.key === " ") {
			event.preventDefault();
			handler();
		}
	};
}

/** Screen pixels an arrow key pans the map. */
const KEY_PAN_PX = 40;

/**
 * The traffic map's drawing surface: nodes and curved edges in plain SVG, with
 * zoom and pan shared with the other maps (components/common/map-zoom.tsx):
 * Ctrl/⌘ + wheel or a pinch zooms, a plain wheel pans a zoomed-in map, dragging
 * empty space pans, the buttons zoom in, out, to fit and back to 100%, and
 * + − 0 and the arrow keys work on the focused map. Layout is the caller's (see
 * `lib/platform/traffic/layout.ts`); a node dragged somewhere else stays there,
 * remembered per `layoutKey`, until the layout is reset. Hovering a node brings
 * its own edges forward and fades the rest; double-clicking opens it.
 */
export default function TrafficCanvas({
	nodes,
	edges,
	positions,
	selectedId,
	onSelectNode,
	onSelectEdge,
	onClearSelection,
	pulses,
	fresh,
	minHeightPx = 520,
	onOpenNode,
	layoutKey,
}: TrafficCanvasProps) {
	const m = getMessage();
	const svgRef = useRef<SVGSVGElement | null>(null);
	const [view, setView] = useState({ k: 1, x: 0, y: 0 });
	const [hovered, setHovered] = useState<string | null>(null);
	const drag = useRef<Drag | null>(null);
	const reducedMotion = usePrefersReducedMotion();
	const [overrides, setOverrides] = useState<Overrides>({});
	useEffect(() => setOverrides(loadOverrides(layoutKey)), [layoutKey]);

	// The fit follows the computed layout only, so dragging a node never
	// rescales the map under the pointer.
	const liveBounds = useMemo(() => layoutBounds(positions), [positions]);
	// SHIELD: map zoom — while the view is the fitted one it follows the layout
	// as the live data grows; once the person zooms or pans, the frame holds
	// still, so a refresh never moves their view. "Fit" lets it follow again.
	const [held, setHeld] = useState<typeof liveBounds | null>(null);
	const bounds = held ?? liveBounds;
	const hold = useCallback(() => setHeld((h) => h ?? liveBounds), [liveBounds]);
	const viewRef = useRef(view);
	useEffect(() => {
		viewRef.current = view;
	}, [view]);
	const pinch = usePinch();
	const pinchK = useRef(1);
	const placed = useMemo(() => {
		if (!Object.keys(overrides).length) return positions;
		const next = new Map(positions);
		for (const [id, p] of Object.entries(overrides)) {
			if (next.has(id)) next.set(id, { x: p.x, y: p.y, angle: Math.atan2(p.y, p.x) });
		}
		return next;
	}, [positions, overrides]);
	// Labels keep one on-screen size however far the layout is scaled to fit.
	const [box, setBox] = useState({ width: 0, height: 0 });
	useEffect(() => {
		const svg = svgRef.current;
		if (!svg || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => setBox({ width: svg.clientWidth, height: svg.clientHeight }));
		observer.observe(svg);
		return () => observer.disconnect();
	}, []);
	const fitScale = box.width && box.height ? Math.min(box.width / bounds.width, box.height / bounds.height) : 1;
	/** Layout units per screen pixel, at the current zoom. */
	const unitsPerPixel = 1 / (fitScale * view.k);
	const labelSize = Math.min(28, Math.max(8, 11 / (fitScale * view.k)));
	const maxEdgeCalls = useMemo(() => Math.max(0, ...edges.map((e) => e.calls)), [edges]);
	const maxNodeCalls = useMemo(() => Math.max(0, ...nodes.map((n) => n.calls)), [nodes]);

	const focus = hovered ?? selectedId ?? null;
	const focusEdges = useMemo(() => {
		if (!focus) return null;
		const set = new Set<string>();
		const nodesInFocus = new Set<string>([focus]);
		for (const e of edges) {
			if (e.id === focus || e.from === focus || e.to === focus) {
				set.add(e.id);
				nodesInFocus.add(e.from);
				nodesInFocus.add(e.to);
			}
		}
		return { edges: set, nodes: nodesInFocus };
	}, [edges, focus]);

	const fit = useCallback(() => {
		setHeld(null);
		setView({ k: 1, x: 0, y: 0 });
	}, []);
	const resetLayout = useCallback(() => {
		setOverrides({});
		saveOverrides(layoutKey, {});
	}, [layoutKey]);
	/** Zoom to `next(k)`, keeping `point` (viewBox units; default the middle) where it is. */
	const zoomTo = useCallback(
		(next: (k: number) => number, point?: { x: number; y: number }) => {
			hold();
			const c = point ?? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
			setView((v) => {
				const k = clampZoom(next(v.k));
				const wx = (c.x - v.x) / v.k;
				const wy = (c.y - v.y) / v.k;
				return { k, x: c.x - wx * k, y: c.y - wy * k };
			});
		},
		[hold, bounds]
	);
	const zoomBy = useCallback((factor: number) => zoomTo((k) => k * factor), [zoomTo]);
	/** Pan by screen pixels. */
	const panBy = useCallback(
		(dx: number, dy: number) => {
			hold();
			const perPixel = fitScale ? 1 / fitScale : 1;
			setView((v) => ({ ...v, x: v.x + dx * perPixel, y: v.y + dy * perPixel }));
		},
		[hold, fitScale]
	);
	const toViewBox = useCallback((clientX: number, clientY: number) => {
		const ctm = svgRef.current?.getScreenCTM?.();
		if (!ctm || typeof DOMPoint === "undefined") return undefined;
		const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
		return { x: p.x, y: p.y };
	}, []);

	// Native, non-passive listener: React's wheel handler cannot stop the page
	// from scrolling while the map zooms. Ctrl/⌘ + wheel (a trackpad pinch)
	// zooms around the pointer; a plain wheel pans a zoomed-in map and otherwise
	// scrolls the page, as on the other maps.
	useEffect(() => {
		const svg = svgRef.current;
		if (!svg) return;
		const onWheel = (event: WheelEvent) => {
			if (event.ctrlKey || event.metaKey) {
				event.preventDefault();
				zoomTo((k) => k * wheelFactor(event.deltaY), toViewBox(event.clientX, event.clientY));
				return;
			}
			if (viewRef.current.k <= 1) return;
			event.preventDefault();
			panBy(-event.deltaX, -event.deltaY);
		};
		svg.addEventListener("wheel", onWheel, { passive: false });
		return () => svg.removeEventListener("wheel", onWheel);
	}, [zoomTo, panBy, toViewBox]);

	// A second finger turns a drag into a pinch. Capture phase, so a finger on a node counts too.
	const onPointerDownCapture = (event: ReactPointerEvent<SVGSVGElement>) => {
		if (event.button !== 0 || !pinch.down(event)) return;
		drag.current = null;
		pinchK.current = viewRef.current.k;
	};
	const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
		if (event.button !== 0 || pinch.active()) return;
		drag.current = { mode: "pan", x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, moved: false };
	};
	const onNodePointerDown = (id: string) => (event: ReactPointerEvent<SVGGElement>) => {
		if (event.button !== 0 || pinch.active()) return;
		const p = placed.get(id);
		if (!p) return;
		// A press on a node moves the node, not the map.
		event.stopPropagation();
		drag.current = { mode: "node", id, x: event.clientX, y: event.clientY, px: p.x, py: p.y, moved: false };
	};
	const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
		const p = pinch.move(event);
		if (p) {
			zoomTo(() => pinchK.current * p.ratio, toViewBox(p.mid.x, p.mid.y));
			return;
		}
		const d = drag.current;
		if (!d) return;
		const pixels = Math.hypot(event.clientX - d.x, event.clientY - d.y);
		if (!d.moved && pixels < 4) return;
		if (!d.moved) {
			event.currentTarget.setPointerCapture?.(event.pointerId);
			if (d.mode === "pan") hold();
		}
		d.moved = true;
		if (d.mode === "node") {
			// Inside the zoomed group, so undo the zoom as well as the fit.
			const x = d.px + (event.clientX - d.x) * unitsPerPixel;
			const y = d.py + (event.clientY - d.y) * unitsPerPixel;
			setOverrides((o) => ({ ...o, [d.id]: { x, y } }));
			return;
		}
		// Panning moves the zoomed group itself, which sits outside the zoom.
		const scale = unitsPerPixel * view.k;
		setView((v) => ({ ...v, x: d.vx + (event.clientX - d.x) * scale, y: d.vy + (event.clientY - d.y) * scale }));
	};
	const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
		// A drag that moved is a pan or a move, and a pinch is a zoom: neither also counts as a click.
		const pinched = pinch.up(event);
		const d = drag.current;
		const moved = d?.moved || pinched;
		drag.current = null;
		if (d?.mode === "node" && moved) setOverrides((o) => (saveOverrides(layoutKey, o), o));
		if (moved) {
			const swallow = (e: Event) => {
				e.stopPropagation();
				window.removeEventListener("click", swallow, true);
			};
			window.addEventListener("click", swallow, true);
			setTimeout(() => window.removeEventListener("click", swallow, true), 0);
		}
	};

	return (
		<div
			className="relative w-full overflow-hidden rounded-lg border border-stone-200 bg-stone-50/60 outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:bg-stone-950/40"
			style={{ minHeight: minHeightPx }}
			tabIndex={0}
			aria-label={m.MAP_ZOOM_HINT}
			title={m.MAP_ZOOM_HINT}
			data-testid="traffic-canvas-frame"
			onKeyDown={(event) => {
				// SHIELD: Esc on the map clears the highlight.
				if (event.key === "Escape" && selectedId && onClearSelection) {
					event.stopPropagation();
					onClearSelection();
					return;
				}
				// SHIELD: map zoom — keys on the focused map (not on a node, whose arrows are its own).
				if (event.target !== event.currentTarget) return;
				const action = zoomKey(event.key);
				const pan: Record<string, [number, number]> = { ArrowLeft: [KEY_PAN_PX, 0], ArrowRight: [-KEY_PAN_PX, 0], ArrowUp: [0, KEY_PAN_PX], ArrowDown: [0, -KEY_PAN_PX] };
				if (action === "in") zoomBy(ZOOM_STEP);
				else if (action === "out") zoomBy(1 / ZOOM_STEP);
				else if (action === "reset") zoomTo(() => 1);
				else if (pan[event.key]) panBy(...pan[event.key]);
				else return;
				event.preventDefault();
			}}
		>
			<svg
				ref={svgRef}
				role="img"
				aria-label={m.TRAFFIC_GRAPH_LABEL}
				viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
				preserveAspectRatio="xMidYMid meet"
				className="block w-full cursor-grab touch-none select-none active:cursor-grabbing"
				style={{ height: minHeightPx }}
				onPointerDownCapture={onPointerDownCapture}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
				onPointerLeave={onPointerUp}
				onClick={(event) => {
					// SHIELD: a click on empty space clears the highlight. Clicks on a
					// node or connection bubble here too; a pan's closing click never
					// arrives (onPointerUp swallows it).
					if (!selectedId || !onClearSelection) return;
					if ((event.target as Element).closest?.('[role="button"]')) return;
					onClearSelection();
				}}
			>
				<g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
					<g>
						{edges.map((edge) => {
							const from = placed.get(edge.from);
							const to = placed.get(edge.to);
							if (!from || !to) return null;
							const d = edgePath(from, to);
							const style = KIND_STYLE[edge.kind] ?? SELF_STYLE;
							const dimmed = focusEdges ? !focusEdges.edges.has(edge.id) : false;
							const selected = selectedId === edge.id;
							const failing = edge.errors > 0 || Boolean(edge.alerts);
							return (
								<g
									key={edge.id}
									role="button"
									tabIndex={0}
									aria-label={edge.title}
									className="cursor-pointer focus:outline-hidden"
									onClick={() => onSelectEdge?.(edge.id)}
									onKeyDown={activate(() => onSelectEdge?.(edge.id))}
									onMouseEnter={() => setHovered(edge.id)}
									onMouseLeave={() => setHovered(null)}
								>
									<title>{edge.title}</title>
									{/* Wide invisible hit area: thin edges are hard to click. */}
									<path d={d} fill="none" stroke="transparent" strokeWidth={14} />
									<path
										d={d}
										fill="none"
										strokeLinecap="round"
										strokeWidth={edgeWidth(edge.calls, maxEdgeCalls) + (selected ? 1.5 : 0)}
										strokeDasharray={edge.alerts ? "6 4" : undefined}
										className={`transition-opacity ${failing ? "stroke-red-500 dark:stroke-red-400" : style.edge}`}
										opacity={dimmed ? 0.08 : selected ? 1 : focusEdges ? 0.9 : 0.45}
									/>
									{pulses?.has(edge.id) && !reducedMotion ? (
										<circle r={3.5} className={failing ? "fill-red-500" : style.dot}>
											<animateMotion dur="1.4s" repeatCount="3" path={d} />
										</circle>
									) : null}
								</g>
							);
						})}
					</g>
					<g>
						{nodes.map((node) => {
							const p = placed.get(node.id);
							if (!p) return null;
							const r = nodeRadius(node.calls, maxNodeCalls);
							const style = KIND_STYLE[node.kind] ?? SELF_STYLE;
							const Icon = node.icon ?? KIND_ICON[node.kind];
							const dimmed = focusEdges ? !focusEdges.nodes.has(node.id) : false;
							const selected = selectedId === node.id;
							const isCentre = Math.abs(p.x) < 1 && Math.abs(p.y) < 1;
							const cos = Math.cos(p.angle);
							const sin = Math.sin(p.angle);
							const anchor = isCentre ? "middle" : cos > 0.3 ? "start" : cos < -0.3 ? "end" : "middle";
							const lx = isCentre ? 0 : cos * (r + 8);
							const ly = isCentre ? r + 16 : sin * (r + 8) + (Math.abs(cos) <= 0.3 ? (sin > 0 ? 10 : -4) : 4);
							const errorRate = node.calls ? node.errors / node.calls : 0;
							return (
								<g
									key={node.id}
									transform={`translate(${p.x} ${p.y})`}
									role="button"
									tabIndex={0}
									aria-label={node.title}
									className="cursor-pointer focus:outline-hidden active:cursor-grabbing [&:focus-visible>circle.ring]:stroke-emerald-500"
									opacity={dimmed ? 0.25 : 1}
									onPointerDown={onNodePointerDown(node.id)}
									// SHIELD: the second click of a double-click opens the node; it must
									// not also toggle the highlight off.
									onClick={(event) => event.detail < 2 && onSelectNode?.(node.id)}
									onDoubleClick={() => onOpenNode?.(node.id)}
									onKeyDown={(event) => {
										if (event.key === "Enter" && event.shiftKey && onOpenNode) {
											event.preventDefault();
											onOpenNode(node.id);
											return;
										}
										activate(() => onSelectNode?.(node.id))(event);
									}}
									onMouseEnter={() => setHovered(node.id)}
									onMouseLeave={() => setHovered(null)}
								>
									<title>{node.title}</title>
									{fresh?.has(node.id) && !reducedMotion ? (
										<circle r={r + 6} className={`${style.halo} animate-ping`} style={{ transformOrigin: "center", transformBox: "fill-box" }} />
									) : null}
									<circle
										r={r + 3}
										className={`ring-3 fill-none ${selected ? "stroke-stone-900 dark:stroke-stone-100" : "stroke-transparent"}`}
										strokeWidth={2}
									/>
									<circle r={r} className={style.node} strokeWidth={1.5} />
									{errorRate > 0 ? (
										<circle
											r={r}
											fill="none"
											className="stroke-red-500 dark:stroke-red-400"
											strokeWidth={2.5}
											strokeDasharray={`${(errorRate * 2 * Math.PI * r).toFixed(1)} ${(2 * Math.PI * r).toFixed(1)}`}
											transform="rotate(-90)"
										/>
									) : null}
									{Icon ? <Icon x={-7} y={-7} width={14} height={14} className={style.icon} aria-hidden /> : null}
									{node.alerts ? (
										<g transform={`translate(${(r * 0.72).toFixed(1)} ${(-r * 0.72).toFixed(1)})`}>
											<circle r={8} className="fill-red-600 stroke-white dark:stroke-stone-950" strokeWidth={1.5} />
											<text textAnchor="middle" dy="0.35em" fontSize={9} className="pointer-events-none fill-white font-semibold">
												{node.alerts > 99 ? "99+" : node.alerts}
											</text>
										</g>
									) : null}
									<text
										x={lx}
										y={ly}
										textAnchor={anchor}
										fontSize={labelSize}
										className="pointer-events-none fill-stone-700 font-medium dark:fill-stone-200"
										style={{ paintOrder: "stroke" }}
										stroke="transparent"
									>
										{truncate(node.label)}
									</text>
								</g>
							);
						})}
					</g>
				</g>
			</svg>
			<div className="absolute right-2 top-2 flex flex-col items-end gap-1">
				<ZoomControls zoom={view.k} onIn={() => zoomBy(ZOOM_STEP)} onOut={() => zoomBy(1 / ZOOM_STEP)} onFit={fit} onReset={() => zoomTo(() => 1)} />
				{(Object.keys(overrides).length ? [{ label: m.TRAFFIC_RESET_LAYOUT, icon: <LayoutGrid className="size-3.5" />, onClick: resetLayout }] : []).map((b) => (
					<button
						key={b.label}
						type="button"
						aria-label={b.label}
						title={b.label}
						onClick={b.onClick}
						className="inline-flex size-7 items-center justify-center rounded-md border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
					>
						{b.icon}
					</button>
				))}
			</div>
		</div>
	);
}
