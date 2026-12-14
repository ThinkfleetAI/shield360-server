"use client";

import { AlertTriangle, Ban, CheckCircle2, Flame, type LucideIcon } from "lucide-react";
import getMessage from "@/constants/messages";
import type { LiveThreat } from "@/lib/security/live/shared";
import { cx } from "@/utils/cx";

// SHIELD: live security views — how each threat looks. A colorblind-safe set
// (Okabe-Ito: gray, orange, blue, vermillion), lighter in dark mode, and
// never color alone: each threat has its own icon, and on the map its own
// line pattern (solid, dashed, dotted, thick solid).

export const THREAT_STROKE: Record<LiveThreat, string> = {
	clean: "stroke-[#8a8a8a] dark:stroke-[#a3a3a3]",
	suspicious: "stroke-[#E69F00] dark:stroke-[#F0B840]",
	blocked: "stroke-[#0072B2] dark:stroke-[#56B4E9]",
	attack: "stroke-[#D55E00] dark:stroke-[#FF7A33]",
};
export const THREAT_FILL: Record<LiveThreat, string> = {
	clean: "fill-[#8a8a8a] dark:fill-[#a3a3a3]",
	suspicious: "fill-[#E69F00] dark:fill-[#F0B840]",
	blocked: "fill-[#0072B2] dark:fill-[#56B4E9]",
	attack: "fill-[#D55E00] dark:fill-[#FF7A33]",
};
export const THREAT_TEXT: Record<LiveThreat, string> = {
	clean: "text-[#6b6b6b] dark:text-[#a3a3a3]",
	suspicious: "text-[#9a6700] dark:text-[#F0B840]",
	blocked: "text-[#005a8c] dark:text-[#56B4E9]",
	attack: "text-[#b34700] dark:text-[#FF7A33]",
};
export const THREAT_BG: Record<LiveThreat, string> = {
	clean: "bg-bg-secondary",
	suspicious: "bg-[#E69F00]/10",
	blocked: "bg-[#0072B2]/10",
	attack: "bg-[#D55E00]/10",
};
/** Line patterns, so the map reads in grayscale too. */
export const THREAT_DASH: Record<LiveThreat, string | undefined> = { clean: undefined, suspicious: "6 4", blocked: "2 4", attack: undefined };
export const THREAT_ICON: Record<LiveThreat, LucideIcon> = { clean: CheckCircle2, suspicious: AlertTriangle, blocked: Ban, attack: Flame };

export function ThreatBadge({ threat, className }: { threat: LiveThreat; className?: string }) {
	const m = getMessage();
	const Icon = THREAT_ICON[threat];
	return (
		<span className={cx("inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium", THREAT_BG[threat], THREAT_TEXT[threat], className)}>
			<Icon className="size-3" aria-hidden />
			{m.SLV_THREAT_LABELS[threat]}
		</span>
	);
}

/** The legend: each threat's icon, color and line, with what it means. */
export function ThreatLegend() {
	const m = getMessage();
	return (
		<ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-tertiary" aria-label={m.SLV_LEGEND_LABEL}>
			{(["clean", "suspicious", "blocked", "attack"] as const).map((t) => {
				const Icon = THREAT_ICON[t];
				return (
					<li key={t} className="flex items-center gap-1.5" title={m.SLV_THREAT_HINTS[t]}>
						<svg width="22" height="8" aria-hidden>
							<line x1="1" y1="4" x2="21" y2="4" strokeWidth={t === "attack" ? 3 : 2} strokeDasharray={THREAT_DASH[t]} className={THREAT_STROKE[t]} />
						</svg>
						<Icon className={cx("size-3.5", THREAT_TEXT[t])} aria-hidden />
						<span>{m.SLV_THREAT_LABELS[t]}</span>
					</li>
				);
			})}
		</ul>
	);
}
