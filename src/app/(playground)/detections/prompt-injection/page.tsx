"use client";

import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import PromptInjection from "@/components/(playground)/compliance/prompt-injection";
import getMessage from "@/constants/messages";
import { detectionViewHref } from "@/lib/detections/links";
import SourceViewBack from "@/components/(playground)/detections/source-view-back";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → Prompt injection.
export default function PromptInjectionPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.INJECTION_PAGE_EYEBROW}
				title={m.INJECTION_PAGE_TITLE}
				description={m.INJECTION_PAGE_DESCRIPTION}
				icon={<ShieldAlert className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			{/* SHIELD: security consolidation — a source's own view of the one Detections list. */}
			<SourceViewBack sources={["prompt_injection"]} />
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex items-center justify-end gap-3 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					{/* SHIELD: unified violations — the same decisions, with every other kind, in one feed. */}
					<Link href={detectionViewHref("violation", { category: "prompt_injection" })} className="text-xs text-sky-700 underline dark:text-sky-400">
						{m.UNIFIED_VIOLATIONS_ALSO_IN_FEED}
					</Link>
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					<PromptInjection />
				</div>
			</section>
		</div>
	);
}
