"use client";

// SHIELD: crawler handling — the crawler badge: the vendor's logo where an
// open-licensed icon exists (simple-icons, CC0, bundled; nothing is fetched
// at run time), otherwise a glyph per category, with a check mark when
// verified and a red "Spoofed" when a client only claims the crawler. Kept
// in its own component so the live map, its replay and every list use one.

import { BadgeCheck, Bot, BrainCircuit, ChartLine, MessageSquareText, Search, ShieldAlert } from "lucide-react";
import { siAnthropic, siApple, siBaidu, siBytedance, siDuckduckgo, siGoogle, siHuawei, siMeta, siPerplexity, siSemrush } from "simple-icons";
import getMessage from "@/constants/messages";
import { crawlerOf, type CrawlerBadgeData, type CrawlerLogo, type CrawlerMarker } from "@/lib/security/crawlers/catalog";
import { cx } from "@/utils/cx";
import { crawlerLabel, crawlerMarker, crawlerName } from "./labels";

const LOGO_PATH: Record<CrawlerLogo, string> = {
	google: siGoogle.path,
	apple: siApple.path,
	anthropic: siAnthropic.path,
	perplexity: siPerplexity.path,
	meta: siMeta.path,
	baidu: siBaidu.path,
	duckduckgo: siDuckduckgo.path,
	huawei: siHuawei.path,
	semrush: siSemrush.path,
	bytedance: siBytedance.path,
};

const MARKER_ICON: Record<CrawlerMarker, typeof Search> = { search: Search, ai_training: BrainCircuit, ai_assistant: MessageSquareText, seo: ChartLine, other: Bot };

const STATE_TEXT: Record<CrawlerBadgeData["state"], string> = {
	verified: "text-fg-success-primary",
	spoofed: "text-fg-error-primary",
	claimed: "text-fg-warning-primary",
};

/** The crawler's mark as an SVG element (inside the map's SVG, or on its own). */
export function CrawlerMark({ name, x = 0, y = 0, size = 16, className }: { name: string; x?: number; y?: number; size?: number; className?: string }) {
	const info = crawlerOf(name);
	if (info?.logo) {
		return (
			<svg x={x} y={y} width={size} height={size} viewBox="0 0 24 24" className={cx("text-fg-secondary", className)} aria-hidden>
				<path d={LOGO_PATH[info.logo]} fill="currentColor" />
			</svg>
		);
	}
	const Icon = MARKER_ICON[crawlerMarker(name)];
	return <Icon x={x} y={y} width={size} height={size} className={cx("text-fg-quaternary", className)} aria-hidden />;
}

/** The verified check or the spoofed warning, as an SVG element. */
export function CrawlerStateMark({ state, x = 0, y = 0, size = 10 }: { state: CrawlerBadgeData["state"]; x?: number; y?: number; size?: number }) {
	if (state === "claimed") return null;
	const Icon = state === "verified" ? BadgeCheck : ShieldAlert;
	return <Icon x={x} y={y} width={size} height={size} className={STATE_TEXT[state]} aria-hidden />;
}

/** The chip used in tables, panels and the legend. */
export function CrawlerBadge({ badge, compact = false, className }: { badge: CrawlerBadgeData; compact?: boolean; className?: string }) {
	const m = getMessage();
	const label = crawlerLabel(badge);
	const marker = crawlerMarker(badge.name);
	return (
		<span
			className={cx(
				"inline-flex max-w-full items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ring-1",
				badge.state === "spoofed" ? "bg-error-primary text-error-primary ring-error-secondary" : badge.state === "verified" ? "bg-success-primary text-success-primary ring-success-secondary" : "bg-bg-secondary text-secondary ring-border-secondary",
				className
			)}
			title={`${label} · ${m.CRAWL_MARKERS[marker]}`}
		>
			<svg width="12" height="12" aria-hidden>
				<CrawlerMark name={badge.name} size={12} />
			</svg>
			<span className="truncate">{compact ? crawlerName(badge.name) : label}</span>
			{badge.state === "verified" ? <BadgeCheck className="size-3 shrink-0" aria-label={m.CRAWL_STATE_LABELS.verified} /> : null}
			{badge.state === "spoofed" ? <span className="shrink-0 rounded bg-error-solid px-1 text-[10px] font-semibold uppercase text-white">{m.CRAWL_STATE_LABELS.spoofed}</span> : null}
			{!compact ? <span className="shrink-0 text-[10px] text-tertiary">{m.CRAWL_MARKERS[marker]}</span> : null}
		</span>
	);
}

/** The map legend entries for crawlers. */
export function CrawlerLegend() {
	const m = getMessage();
	return (
		<ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-tertiary" aria-label={m.CRAWL_LEGEND_LABEL}>
			<li className="flex items-center gap-1">
				<BadgeCheck className="size-3.5 text-fg-success-primary" aria-hidden />
				<span>{m.CRAWL_LEGEND_VERIFIED}</span>
			</li>
			<li className="flex items-center gap-1">
				<ShieldAlert className="size-3.5 text-fg-error-primary" aria-hidden />
				<span>{m.CRAWL_LEGEND_SPOOFED}</span>
			</li>
		</ul>
	);
}
