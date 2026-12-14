"use client";

import { Suspense } from "react";
import { FilePlus2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import AiRequests from "@/components/(playground)/compliance/ai-requests";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Compliance → AI requests — asking to use an AI tool, model, MCP
// server, agent or vendor, and its review. ?request=<id> (the link alerts
// carry) opens that request; ?new=1&key=&type=&name=&vendor= opens the form
// pre-filled from the AI inventory; ?status= and ?mine=1 filter the list.
export default function AiRequestsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.INTAKE_PAGE_TITLE}
				description={m.INTAKE_PAGE_DESCRIPTION}
				icon={<FilePlus2 className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<AiRequests />
				</Suspense>
			</section>
		</div>
	);
}
