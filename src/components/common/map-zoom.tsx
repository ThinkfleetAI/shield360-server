"use client";

// SHIELD: zoom and pan for maps and graphs — the APM service map (#913), the
// live security connection graph and the live traffic map. A map stays one
// SVG drawn at its natural size; zoom scales it inside a scrolling frame, so
// scrolling, keyboard focus and node clicks keep working at any zoom. Ctrl/⌘ +
// wheel (and a trackpad pinch) zooms around the pointer, a two-finger pinch
// zooms on touch, dragging pans (from empty space or from a node: a drag that
// moved never counts as a click), and the buttons zoom in, out, to fit and
// back to 100%. The zoom and scroll live in the hook, not in the data, so a
// live map that refreshes every few seconds keeps the person's view; only
// "fit" (or 100%) changes it.

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import getMessage from "@/constants/messages";

export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 3;
export const ZOOM_STEP = 1.25;
/** Pixels a pointer moves before a press becomes a drag. */
export const DRAG_THRESHOLD = 4;

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));

/** The zoom that fits a `width` × `height` drawing in the frame, never above `max` (100% unless asked). */
export function fitZoom(width: number, height: number, frameWidth: number, frameHeight: number, max = 1): number {
	if (width <= 0 || height <= 0 || frameWidth <= 0 || frameHeight <= 0) return 1;
	return clampZoom(Math.min(max, frameWidth / width, frameHeight / height));
}

/**
 * The scroll position that keeps the drawing point under (`px`, `py`) — the
 * pointer, relative to the frame — in place when the zoom goes from `from` to `to`.
 */
export function scrollAfterZoom(scrollLeft: number, scrollTop: number, px: number, py: number, from: number, to: number) {
	const ratio = to / from;
	return { left: (scrollLeft + px) * ratio - px, top: (scrollTop + py) * ratio - py };
}

/** What a key does on a focused map: zoom in, out or back to 100%. Arrow keys are left to the caller (a scrolling frame scrolls natively). */
export function zoomKey(key: string): "in" | "out" | "reset" | null {
	if (key === "+" || key === "=") return "in";
	if (key === "-" || key === "_") return "out";
	if (key === "0") return "reset";
	return null;
}

/** Wheel delta to a zoom factor, the same for every map. */
export const wheelFactor = (deltaY: number) => Math.exp(-deltaY * 0.0025);

/**
 * Two-finger pinch on touch screens. Feed it every pointer event of the
 * surface; it reports the zoom ratio since the pinch began and the midpoint
 * between the fingers in client coordinates.
 */
export function usePinch() {
	const pointers = useRef(new Map<number, { x: number; y: number }>());
	const start = useRef<number | null>(null);
	const spread = () => {
		const [a, b] = Array.from(pointers.current.values());
		return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
	};
	return {
		/** True while two fingers are down. */
		active: () => start.current !== null,
		down(ev: { pointerId: number; clientX: number; clientY: number }) {
			pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
			if (pointers.current.size === 2) start.current = spread().dist || null;
			return start.current !== null;
		},
		move(ev: { pointerId: number; clientX: number; clientY: number }): { ratio: number; mid: { x: number; y: number } } | null {
			if (!pointers.current.has(ev.pointerId)) return null;
			pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
			if (start.current === null || pointers.current.size < 2) return null;
			const { dist, mid } = spread();
			return { ratio: dist / start.current, mid };
		},
		/** Returns true when this lift ended a pinch. */
		up(ev: { pointerId: number }) {
			pointers.current.delete(ev.pointerId);
			if (start.current !== null && pointers.current.size < 2) {
				start.current = null;
				return true;
			}
			return false;
		},
	};
}

export type MapZoomOptions = {
	/** Open fitted to the frame (once), whatever the drawing's size. Default: only a drawing larger than the frame opens fitted. */
	openFitted?: boolean;
	/** The largest zoom "fit" picks; above 1 lets a small drawing grow to fill a wide frame. Default 1. */
	fitMax?: number;
	/** The frame height "fit" fits into, for a frame that grows with its content up to a maximum. Default: the frame's height. */
	fitHeight?: number;
};

export function useMapZoom(width: number, height: number, { openFitted = false, fitMax = 1, fitHeight }: MapZoomOptions = {}) {
	// The frame mounts only once the map has data, so effects follow the element itself, not a ref.
	const frame = useRef<HTMLDivElement | null>(null);
	const [frameEl, setFrameEl] = useState<HTMLDivElement | null>(null);
	const ref = useCallback((el: HTMLDivElement | null) => {
		frame.current = el;
		setFrameEl(el);
	}, []);
	const [zoom, setZoomState] = useState(1);
	const zoomRef = useRef(1);
	const fitted = useRef(false);

	const setZoom = useCallback((next: number, around?: { x: number; y: number }) => {
		const el = frame.current;
		const from = zoomRef.current;
		const to = clampZoom(next);
		if (to === from) return;
		zoomRef.current = to;
		setZoomState(to);
		if (!el) return;
		const px = around?.x ?? el.clientWidth / 2;
		const py = around?.y ?? el.clientHeight / 2;
		const { left, top } = scrollAfterZoom(el.scrollLeft, el.scrollTop, px, py, from, to);
		requestAnimationFrame(() => {
			el.scrollLeft = left;
			el.scrollTop = top;
		});
	}, []);

	const fit = useCallback(() => {
		const el = frame.current;
		if (!el) return;
		setZoom(fitZoom(width, height, el.clientWidth - 2, fitHeight ?? el.clientHeight - 2, fitMax));
	}, [width, height, fitHeight, fitMax, setZoom]);

	// Fit once when the map first appears; later data never refits, so a live map keeps the person's view.
	useEffect(() => {
		const el = frameEl;
		if (!el || fitted.current) return;
		if (openFitted) {
			if (width <= 0 || height <= 0) return;
			fitted.current = true;
			fit();
			return;
		}
		if (width <= 320) return;
		fitted.current = true;
		if (width > el.clientWidth || height > el.clientHeight) fit();
	}, [frameEl, width, height, fit, openFitted]);

	// Ctrl/⌘ + wheel zooms (a trackpad pinch arrives the same way); a plain wheel still scrolls.
	useEffect(() => {
		const el = frameEl;
		if (!el) return;
		const onWheel = (ev: WheelEvent) => {
			if (!ev.ctrlKey && !ev.metaKey) return;
			ev.preventDefault();
			const box = el.getBoundingClientRect();
			setZoom(zoomRef.current * wheelFactor(ev.deltaY), { x: ev.clientX - box.left, y: ev.clientY - box.top });
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, [frameEl, setZoom]);

	// Dragging pans — from empty space or from a node. A press that moved is a drag, never a click.
	const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
	const dragged = useRef(false);
	const pinch = usePinch();
	const pinchZoom = useRef(1);
	const onPointerDown = (ev: ReactPointerEvent<HTMLDivElement>) => {
		const el = frame.current;
		if (!el || ev.button !== 0) return;
		dragged.current = false;
		if (pinch.down(ev)) {
			pinchZoom.current = zoomRef.current;
			drag.current = null;
			return;
		}
		drag.current = { x: ev.clientX, y: ev.clientY, left: el.scrollLeft, top: el.scrollTop, moved: false };
	};
	const onPointerMove = (ev: ReactPointerEvent<HTMLDivElement>) => {
		const el = frame.current;
		if (!el) return;
		const p = pinch.move(ev);
		if (p) {
			dragged.current = true;
			const box = el.getBoundingClientRect();
			setZoom(pinchZoom.current * p.ratio, { x: p.mid.x - box.left, y: p.mid.y - box.top });
			return;
		}
		const d = drag.current;
		if (!d) return;
		const dx = ev.clientX - d.x;
		const dy = ev.clientY - d.y;
		if (!d.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD) return;
		if (!d.moved) {
			d.moved = true;
			el.setPointerCapture?.(ev.pointerId);
		}
		el.scrollLeft = d.left - dx;
		el.scrollTop = d.top - dy;
	};
	const onPointerUp = (ev: ReactPointerEvent<HTMLDivElement>) => {
		if (pinch.up(ev)) dragged.current = true;
		if (drag.current?.moved) {
			dragged.current = true;
			frame.current?.releasePointerCapture?.(ev.pointerId);
		}
		drag.current = null;
	};
	// The click that ends a drag or a pinch selects nothing and clears nothing.
	const onClickCapture = (ev: ReactMouseEvent<HTMLDivElement>) => {
		if (!dragged.current) return;
		dragged.current = false;
		ev.stopPropagation();
		ev.preventDefault();
	};

	const onKeyDown = (ev: ReactKeyboardEvent<HTMLDivElement>) => {
		if (ev.target !== ev.currentTarget) return;
		const action = zoomKey(ev.key);
		if (action === "in") setZoom(zoomRef.current * ZOOM_STEP);
		else if (action === "out") setZoom(zoomRef.current / ZOOM_STEP);
		else if (action === "reset") setZoom(1);
		else return;
		ev.preventDefault();
	};

	return {
		zoom,
		zoomIn: () => setZoom(zoomRef.current * ZOOM_STEP),
		zoomOut: () => setZoom(zoomRef.current / ZOOM_STEP),
		reset: () => setZoom(1),
		fit,
		/** True right after a drag. The frame already swallows the click that ends a drag; kept for callers that check. */
		wasDrag: () => {
			const was = dragged.current;
			dragged.current = false;
			return was;
		},
		frameProps: { ref, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onClickCapture, onKeyDown },
	};
}

const BTN =
	"inline-flex h-7 min-w-7 items-center justify-center rounded-sm px-1.5 text-xs text-stone-700 hover:bg-stone-100 disabled:opacity-40 dark:text-stone-200 dark:hover:bg-stone-800";

export function ZoomControls({ zoom, onIn, onOut, onFit, onReset }: { zoom: number; onIn: () => void; onOut: () => void; onFit: () => void; onReset: () => void }) {
	const m = getMessage();
	return (
		<div role="group" aria-label={m.MAP_ZOOM_GROUP} className="flex items-center gap-0.5 rounded-md border border-stone-200 bg-white p-0.5 shadow-xs dark:border-stone-700 dark:bg-stone-950">
			<button type="button" className={BTN} onClick={onOut} disabled={zoom <= ZOOM_MIN} aria-label={m.MAP_ZOOM_OUT} title={m.MAP_ZOOM_OUT}>
				<Minus className="h-3.5 w-3.5" aria-hidden />
			</button>
			<button type="button" className={`${BTN} w-12 tabular-nums`} onClick={onReset} aria-label={m.MAP_ZOOM_RESET} title={m.MAP_ZOOM_RESET}>
				{Math.round(zoom * 100)}%
			</button>
			<button type="button" className={BTN} onClick={onIn} disabled={zoom >= ZOOM_MAX} aria-label={m.MAP_ZOOM_IN} title={m.MAP_ZOOM_IN}>
				<Plus className="h-3.5 w-3.5" aria-hidden />
			</button>
			<button type="button" className={BTN} onClick={onFit} aria-label={m.MAP_ZOOM_FIT} title={m.MAP_ZOOM_FIT}>
				<Maximize2 className="h-3.5 w-3.5" aria-hidden />
			</button>
		</div>
	);
}
