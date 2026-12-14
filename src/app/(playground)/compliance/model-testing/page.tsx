"use client";

import { Suspense } from "react";
import { TestTubes } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IntermediateState from "@/components/(playground)/intermediate-state";
import ModelTesting from "@/components/(playground)/compliance/model-testing/model-testing";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: Govern → Model testing — validations, unfair discrimination and
// drift tests, material changes, compliance reviews, regulatory actions and
// consumer complaints per AI system (NAIC Exhibit C 10–14, Exhibit B 3j).
// ?asset=<key> opens one system.
export default function ModelTestingPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.CONTROLS_PAGE_EYEBROW} title={m.MODEL_TESTING_PAGE_TITLE} description={m.MODEL_TESTING_PAGE_DESCRIPTION} icon={<TestTubes className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Suspense fallback={<IntermediateState type="loading" />}>
					<ModelTesting />
				</Suspense>
			</section>
		</div>
	);
}
