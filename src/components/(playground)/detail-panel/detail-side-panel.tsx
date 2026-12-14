"use client";

// SHIELD: detail side panel — one right-side panel for a log line, a span or
// a trace: tabs (message, attributes, trace context, resource), a link to
// the full page and an action area. It does not cover the list: the list
// keeps its place, and closing the panel puts the scroll position and focus
// back where they were. Esc closes it; Up and Down move to the previous and
// next row while it is open (not while typing).

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { getQueryActions, useQueryActionsVersion } from "@/lib/platform/filter-query/actions";
import type { SharedQuery } from "@/lib/platform/filter-query/state";
import { isTypingTarget } from "@/components/(playground)/filter-bar/filter-bar";

export type DetailPanelTab = { id: string; label: string; content: ReactNode };

type ScrollMark = { windowY: number; containerTop: number | null; opener: HTMLElement | null };

/**
 * Remember where the reader was when the panel opened (page and list scroll,
 * and the focused row) and put it back when it closes.
 */
export function useScrollRestore(open: boolean, containerRef?: RefObject<HTMLElement | null>) {
	const mark = useRef<ScrollMark | null>(null);
	useEffect(() => {
		if (open) {
			if (!mark.current) {
				const active = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
				mark.current = {
					windowY: typeof window !== "undefined" ? window.scrollY : 0,
					containerTop: containerRef?.current ? containerRef.current.scrollTop : null,
					opener: active && active !== document.body ? active : null,
				};
			}
			return;
		}
		const saved = mark.current;
		mark.current = null;
		if (!saved) return;
		const restore = () => {
			if (containerRef?.current && saved.containerTop !== null) containerRef.current.scrollTop = saved.containerTop;
			window.scrollTo({ top: saved.windowY });
			if (saved.opener?.isConnected) saved.opener.focus({ preventScroll: true });
		};
		restore();
		// Once more after the list has re-rendered without the selection.
		const frame = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(restore) : null;
		return () => {
			if (frame !== null) window.cancelAnimationFrame(frame);
		};
	}, [open, containerRef]);
}

export default function DetailSidePanel({
	open,
	title,
	subtitle,
	tabs,
	defaultTab,
	fullPageHref,
	onClose,
	onPrevious,
	onNext,
	position,
	actions,
	query,
	record,
	scrollContainerRef,
}: {
	open: boolean;
	title: ReactNode;
	subtitle?: ReactNode;
	tabs: DetailPanelTab[];
	defaultTab?: string;
	fullPageHref?: string | null;
	onClose: () => void;
	onPrevious?: (() => void) | null;
	onNext?: (() => void) | null;
	position?: { index: number; total: number } | null;
	/** Extension point: buttons for the record (alerts, dashboards), beside the built-in ones. */
	actions?: ReactNode;
	/** The list's query, for actions registered on the detail panel. */
	query?: SharedQuery;
	record?: Record<string, unknown>;
	/** The list's scrolling element, when it is not the page. */
	scrollContainerRef?: RefObject<HTMLElement | null>;
}) {
	const m = getMessage();
	const [tab, setTab] = useState(defaultTab || tabs[0]?.id);
	const handlers = useRef({ onClose, onPrevious, onNext });
	handlers.current = { onClose, onPrevious, onNext };
	useScrollRestore(open, scrollContainerRef);

	useEffect(() => {
		if (!tabs.some((t) => t.id === tab)) setTab(defaultTab || tabs[0]?.id);
	}, [defaultTab, tab, tabs]);

	useEffect(() => {
		if (!open) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
			if (isTypingTarget(event.target)) return;
			// A menu or popover open inside the page handles its own keys.
			if ((event.target as HTMLElement | null)?.closest?.("[role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]")) return;
			if (event.key === "Escape") {
				event.preventDefault();
				handlers.current.onClose();
			} else if (event.key === "ArrowUp" && handlers.current.onPrevious) {
				event.preventDefault();
				handlers.current.onPrevious();
			} else if (event.key === "ArrowDown" && handlers.current.onNext) {
				event.preventDefault();
				handlers.current.onNext();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open]);

	// SHIELD: query actions — render again when one is registered.
	useQueryActionsVersion();
	if (!open) return null;
	const registered = query ? getQueryActions("detail-panel", { query, record }) : [];

	return (
		<aside
			role="dialog"
			aria-modal="false"
			aria-label={m.DETAIL_PANEL_LABEL}
			data-detail-panel
			className="fixed inset-y-2 right-2 z-40 flex w-[min(42rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-md border border-stone-200 bg-white shadow-2xl dark:border-stone-800 dark:bg-stone-950"
		>
			<header className="flex shrink-0 flex-col gap-2 border-b border-stone-200 px-3 py-2 dark:border-stone-800">
				<div className="flex items-start justify-between gap-2">
					<div className="min-w-0">
						<h2 className="truncate text-sm font-semibold text-stone-950 dark:text-stone-50">{title}</h2>
						{subtitle ? <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{subtitle}</div> : null}
					</div>
					<div className="flex shrink-0 items-center gap-1">
						{position ? <span className="mr-1 text-[11px] tabular-nums text-stone-400">{m.DETAIL_PANEL_POSITION(position.index + 1, position.total)}</span> : null}
						<Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" onClick={() => onPrevious?.()} disabled={!onPrevious} aria-label={m.DETAIL_PANEL_PREVIOUS} title={m.DETAIL_PANEL_PREVIOUS}>
							<ChevronUp className="h-4 w-4" aria-hidden />
						</Button>
						<Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" onClick={() => onNext?.()} disabled={!onNext} aria-label={m.DETAIL_PANEL_NEXT} title={m.DETAIL_PANEL_NEXT}>
							<ChevronDown className="h-4 w-4" aria-hidden />
						</Button>
						<Button type="button" variant="outline" size="sm" className="h-7 w-7 p-0" onClick={onClose} aria-label={m.DETAIL_PANEL_CLOSE} title={m.DETAIL_PANEL_CLOSE}>
							<X className="h-4 w-4" aria-hidden />
						</Button>
					</div>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{fullPageHref ? (
						<Button asChild variant="outline" size="sm" className="h-7 gap-1.5 text-xs">
							<Link href={fullPageHref}>
								<Maximize2 className="h-3.5 w-3.5" aria-hidden />
								{m.DETAIL_PANEL_OPEN_FULL}
							</Link>
						</Button>
					) : null}
					{actions}
					{registered.map((action) => {
						// SHIELD: query actions — an action the caller may not take says why instead of acting.
						const reason = action.disabledReason?.({ query: query!, record }) ?? null;
						return (
							<Button
								key={action.id}
								type="button"
								variant="outline"
								size="sm"
								className={`h-7 text-xs ${reason ? "cursor-not-allowed opacity-60" : ""}`}
								aria-disabled={reason ? true : undefined}
								title={reason || undefined}
								onClick={() => (reason ? undefined : action.run({ query: query!, record }))}
							>
								{action.label}
							</Button>
						);
					})}
				</div>
			</header>
			<Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
				<TabsList className="mx-3 mt-2 w-fit shrink-0">
					{tabs.map((t) => (
						<TabsTrigger key={t.id} value={t.id} className="text-xs">
							{t.label}
						</TabsTrigger>
					))}
				</TabsList>
				{tabs.map((t) => (
					<TabsContent key={t.id} value={t.id} className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
						{t.content}
					</TabsContent>
				))}
			</Tabs>
		</aside>
	);
}
