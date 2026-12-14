import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
// SHIELD: the eyebrow shows only with navigation v2 off, where no breadcrumb names the group.
import NavEyebrow from "./nav-eyebrow";

type FeaturePageHeaderProps = {
	/**
	 * The page's group or kind. With navigation v2 on it is not shown (since
	 * navigation v5, 2026-11-10, the breadcrumb above the page names the
	 * group, Dash0-style); with it off it is a small label before the title.
	 */
	eyebrow?: string;
	title: string;
	/** Shown as a hover tip beside the title (and read out to screen readers), not as a line of its own. */
	description?: string;
	icon: ReactNode;
	tone?: string;
	/** Left-side control (typically an icon-only back button on detail pages). */
	leading?: ReactNode;
	/** SHIELD: a small status beside the title, such as an app's connection light. */
	titleAddon?: ReactNode;
	actions?: ReactNode;
};

/**
 * Shared page title bar for playground surfaces (Telemetry, Agents,
 * Dashboards, Resources, …).
 *
 * SHIELD: navigation v5 — the slim, Dash0-style frame the owner approved on
 * 2026-11-10: one line, the title on the left and the page's actions on the
 * right, so the page's own content starts right under the breadcrumb and
 * tabs. The eyebrow line is gone (the breadcrumb names the group) and the
 * description moved into a hover tip. Call sites pass `h-4 w-4` (or
 * `size-4`) icons; tone is color classes only (border/bg/text) — padding and
 * rounding live here so every page matches.
 */
export default function FeaturePageHeader({
	eyebrow,
	title,
	description,
	icon,
	// SHIELD: Untitled UI "modern" featured icon (white tile, border, skeuomorphic shadow).
	tone = "border-border-primary bg-bg-primary text-fg-secondary",
	leading,
	titleAddon,
	actions,
}: FeaturePageHeaderProps) {
	return (
		<section className="border-b border-border-secondary bg-bg-primary px-4 py-2.5">
			<div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
				{/* SHIELD: the title keeps its width (long names truncate) and the actions wrap, so many tabs never cover the title or its badge. */}
				<div className="flex min-w-0 items-center gap-2 md:max-w-[45%] md:shrink-0">
					{leading ? <div className="shrink-0">{leading}</div> : null}
					<span className={`inline-flex size-7 shrink-0 items-center justify-center rounded-md border p-1.5 shadow-xs-skeuomorphic ${tone}`} aria-hidden="true">
						{icon}
					</span>
					{eyebrow ? <NavEyebrow fallback={eyebrow} /> : null}
					<h1 className="truncate text-lg font-semibold leading-7 text-text-primary">{title}</h1>
					{titleAddon ? <span className="shrink-0">{titleAddon}</span> : null}
					{description ? (
						<TooltipProvider>
							<Tooltip delayDuration={150}>
								<TooltipTrigger asChild>
									<button
										type="button"
										className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-quaternary hover:text-fg-quaternary_hover focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-brand"
									>
										<Info className="size-3.5" aria-hidden="true" />
										<span className="sr-only">{description}</span>
									</button>
								</TooltipTrigger>
								<TooltipContent side="bottom" align="start" className="max-w-sm text-xs leading-relaxed">
									{description}
								</TooltipContent>
							</Tooltip>
						</TooltipProvider>
					) : null}
				</div>
				{actions ? <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 md:flex-1">{actions}</div> : null}
			</div>
		</section>
	);
}
