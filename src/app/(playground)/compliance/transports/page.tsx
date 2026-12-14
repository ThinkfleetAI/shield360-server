"use client";

import { Suspense } from "react";
import { Truck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import Transports from "@/components/(playground)/compliance/transports/transports";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

// SHIELD: Govern → Transports — approved, audited releases of prompts, the
// approved-model list and policy settings between the project's environments,
// with rollback. ?transport=<id> opens one; ?status= filters the list.
export default function TransportsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CONTROLS_PAGE_EYEBROW}
				title={m.TRANSPORT_PAGE_TITLE}
				description={m.TRANSPORT_PAGE_DESCRIPTION}
				icon={<Truck className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<Transports />
				</Suspense>
			</section>
		</div>
	);
}
