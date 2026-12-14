"use client";

import { AppWindow, Apple, Bot, BrainCircuit, Database, Globe, Laptop, Sparkles, Wrench, type LucideIcon } from "lucide-react";
import getMessage from "@/constants/messages";
import { TRAFFIC_TARGET_KINDS, type TrafficTargetKind } from "@/lib/platform/traffic/targets";

/**
 * A target kind; `service`, an AI app or site a computer used; `self`, the
 * agent (or agents) whose traffic is drawn; or `computer`, a machine running
 * the collector.
 */
export type TrafficCanvasKind = TrafficTargetKind | "service" | "self" | "computer";
export type TrafficLegendKind = TrafficTargetKind | "service";

interface KindStyle {
	node: string;
	icon: string;
	edge: string;
	dot: string;
	halo: string;
	chip: string;
	swatch: string;
}

// Literal class names so Tailwind keeps them; one hue per kind, both themes.
export const KIND_STYLE: Record<TrafficCanvasKind, KindStyle> = {
	model: {
		node: "fill-violet-50 stroke-violet-500 dark:fill-violet-950 dark:stroke-violet-400",
		icon: "text-violet-600 dark:text-violet-300",
		edge: "stroke-violet-400 dark:stroke-violet-500",
		dot: "fill-violet-500 dark:fill-violet-300",
		halo: "fill-violet-400/30",
		chip: "border-violet-200 text-violet-800 dark:border-violet-900 dark:text-violet-200",
		swatch: "bg-violet-500",
	},
	tool: {
		node: "fill-amber-50 stroke-amber-500 dark:fill-amber-950 dark:stroke-amber-400",
		icon: "text-amber-600 dark:text-amber-300",
		edge: "stroke-amber-400 dark:stroke-amber-500",
		dot: "fill-amber-500 dark:fill-amber-300",
		halo: "fill-amber-400/30",
		chip: "border-amber-200 text-amber-800 dark:border-amber-900 dark:text-amber-200",
		swatch: "bg-amber-500",
	},
	database: {
		node: "fill-emerald-50 stroke-emerald-500 dark:fill-emerald-950 dark:stroke-emerald-400",
		icon: "text-emerald-600 dark:text-emerald-300",
		edge: "stroke-emerald-400 dark:stroke-emerald-500",
		dot: "fill-emerald-500 dark:fill-emerald-300",
		halo: "fill-emerald-400/30",
		chip: "border-emerald-200 text-emerald-800 dark:border-emerald-900 dark:text-emerald-200",
		swatch: "bg-emerald-500",
	},
	host: {
		node: "fill-sky-50 stroke-sky-500 dark:fill-sky-950 dark:stroke-sky-400",
		icon: "text-sky-600 dark:text-sky-300",
		edge: "stroke-sky-400 dark:stroke-sky-500",
		dot: "fill-sky-500 dark:fill-sky-300",
		halo: "fill-sky-400/30",
		chip: "border-sky-200 text-sky-800 dark:border-sky-900 dark:text-sky-200",
		swatch: "bg-sky-500",
	},
	service: {
		node: "fill-fuchsia-50 stroke-fuchsia-500 dark:fill-fuchsia-950 dark:stroke-fuchsia-400",
		icon: "text-fuchsia-600 dark:text-fuchsia-300",
		edge: "stroke-fuchsia-400 dark:stroke-fuchsia-500",
		dot: "fill-fuchsia-500 dark:fill-fuchsia-300",
		halo: "fill-fuchsia-400/30",
		chip: "border-fuchsia-200 text-fuchsia-800 dark:border-fuchsia-900 dark:text-fuchsia-200",
		swatch: "bg-fuchsia-500",
	},
	agent: {
		node: "fill-rose-50 stroke-rose-500 dark:fill-rose-950 dark:stroke-rose-400",
		icon: "text-rose-600 dark:text-rose-300",
		edge: "stroke-rose-400 dark:stroke-rose-500",
		dot: "fill-rose-500 dark:fill-rose-300",
		halo: "fill-rose-400/30",
		chip: "border-rose-200 text-rose-800 dark:border-rose-900 dark:text-rose-200",
		swatch: "bg-rose-500",
	},
	self: {
		node: "fill-stone-900 stroke-stone-900 dark:fill-stone-100 dark:stroke-stone-100",
		icon: "text-white dark:text-stone-900",
		edge: "stroke-stone-400 dark:stroke-stone-500",
		dot: "fill-stone-600 dark:fill-stone-300",
		halo: "fill-stone-400/30",
		chip: "border-stone-200 text-stone-800 dark:border-stone-800 dark:text-stone-200",
		swatch: "bg-stone-900 dark:bg-stone-100",
	},
	// Computers are origins too, so they read as the same family as agents, a shade apart.
	computer: {
		node: "fill-indigo-600 stroke-indigo-700 dark:fill-indigo-300 dark:stroke-indigo-200",
		icon: "text-white dark:text-indigo-950",
		edge: "stroke-indigo-400 dark:stroke-indigo-500",
		dot: "fill-indigo-500 dark:fill-indigo-300",
		halo: "fill-indigo-400/30",
		chip: "border-indigo-200 text-indigo-800 dark:border-indigo-900 dark:text-indigo-200",
		swatch: "bg-indigo-600 dark:bg-indigo-300",
	},
};

export const SELF_STYLE = KIND_STYLE.self;

export const KIND_ICON: Record<TrafficCanvasKind, LucideIcon> = {
	model: BrainCircuit,
	tool: Wrench,
	database: Database,
	host: Globe,
	service: Sparkles,
	agent: Bot,
	self: Bot,
	computer: Laptop,
};

/** The icon for a computer, by the OS its collector reports (Go's GOOS). */
export function computerIcon(os: string): LucideIcon {
	if (os === "darwin") return Apple;
	if (os === "windows") return AppWindow;
	return Laptop;
}

interface TrafficLegendProps<K extends TrafficLegendKind> {
	counts: Partial<Record<K, number>>;
	hidden: Set<K>;
	onToggle: (kind: K) => void;
	kinds?: readonly K[];
}

/** Legend and filter in one: each chip names a kind and hides or shows it. */
export function TrafficLegend<K extends TrafficLegendKind = TrafficTargetKind>({
	counts,
	hidden,
	onToggle,
	kinds = TRAFFIC_TARGET_KINDS as unknown as readonly K[],
}: TrafficLegendProps<K>) {
	const m = getMessage();
	return (
		<div role="group" aria-label={m.TRAFFIC_FILTER_KINDS} className="flex flex-wrap items-center gap-1.5">
			{kinds.map((kind) => {
				const off = hidden.has(kind);
				const count = counts[kind] ?? 0;
				return (
					<button
						key={kind}
						type="button"
						aria-pressed={!off}
						onClick={() => onToggle(kind)}
						className={`inline-flex items-center gap-1.5 rounded-full border bg-white px-2 py-0.5 text-xs transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:bg-stone-900 ${
							off ? "border-stone-200 text-stone-400 line-through dark:border-stone-800 dark:text-stone-500" : KIND_STYLE[kind].chip
						}`}
					>
						<span className={`size-2 rounded-full ${off ? "bg-stone-300 dark:bg-stone-700" : KIND_STYLE[kind].swatch}`} />
						{m.TRAFFIC_KIND_LABELS[kind]}
						<span className="tabular-nums text-stone-500 dark:text-stone-400">{count.toLocaleString()}</span>
					</button>
				);
			})}
		</div>
	);
}
