"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import getMessage from "@/constants/messages";
import { detectionsHref } from "@/lib/detections/links";
import type { DetectionSource } from "@/lib/detections/unified";

/**
 * SHIELD: security consolidation — the bar above a source's own view (under
 * /detections): back to the one list, narrowed to the source, and what this
 * view is for.
 */
export default function SourceViewBack({ sources }: { sources: readonly DetectionSource[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap items-center gap-3 border-b border-stone-200 px-4 py-2 text-xs dark:border-stone-800" data-testid="detections-source-view">
			<Link href={detectionsHref(sources)} className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-400">
				<ArrowLeft className="h-3.5 w-3.5" aria-hidden />
				{m.DETECTIONS_BACK_TO_LIST}
			</Link>
			<span className="text-stone-500 dark:text-stone-400">{m.DETECTIONS_SOURCE_VIEW_PURPOSE}</span>
		</div>
	);
}
