"use client";

import { ExternalLink } from "lucide-react";
import getMessage from "@/constants/messages";
import { detectIndicator, linksForIndicator, type IndicatorKind } from "@/lib/security/indicator-links";
import { cn } from "@/lib/utils";

// SHIELD: inline enrichment links — small public-lookup links beside an
// indicator (lib/security/indicator-links.ts decides what is one and builds
// the URLs from the validated indicator only). Each opens in a new tab with
// rel="noopener noreferrer", so the lookup site gets neither this page nor
// its address. Renders nothing for a value that is no indicator.

export default function IndicatorLinks({ value, kinds, className }: { value: string; kinds?: readonly IndicatorKind[]; className?: string }) {
	const m = getMessage();
	const indicator = detectIndicator(value, kinds);
	if (!indicator) return null;
	return (
		<span className={cn("inline-flex flex-wrap items-center gap-1.5 align-middle", className)} data-testid="indicator-links">
			{linksForIndicator(indicator).map((link) => (
				<a
					key={link.source}
					href={link.href}
					target="_blank"
					rel="noopener noreferrer"
					referrerPolicy="no-referrer"
					onClick={(e) => e.stopPropagation()}
					aria-label={m.ENRICH_LINK_ARIA(m.ENRICH_SOURCE_LABEL[link.source], indicator.value)}
					title={m.ENRICH_LINK_ARIA(m.ENRICH_SOURCE_LABEL[link.source], indicator.value)}
					className="inline-flex items-center gap-0.5 rounded-xs text-[11px] font-medium text-sky-700 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500 dark:text-sky-400"
				>
					{m.ENRICH_SOURCE_LABEL[link.source]}
					<ExternalLink className="h-3 w-3" aria-hidden />
				</a>
			))}
		</span>
	);
}
