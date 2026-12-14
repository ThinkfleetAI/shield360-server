"use client";

import { Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Radar } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import DetectionBuilder from "@/components/(playground)/rule-engine/detections/builder";
import { Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { isKind } from "@/lib/platform/detections/types";

// SHIELD: one detection rule — /rule-engine/detections/new?kind=threshold to
// write one, /rule-engine/detections/<id> to open a saved one.

function DetectionScreen() {
	const m = getMessage();
	const params = useParams();
	const search = useSearchParams();
	const id = String(params?.id || "");
	const requested = search?.get("kind");
	const isNew = id === "new";
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.RULE_ENGINE_BREADCRUMB}
				title={isNew ? m.DETECTION_NEW_TITLE : m.DETECTION_TITLE}
				description={m.DETECTION_PAGE_DESCRIPTION}
				icon={<Radar className="h-4 w-4" />}
				tone="border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-900/70 dark:bg-purple-950/40 dark:text-purple-300"
			/>
			<div className="min-h-0 flex-1 overflow-y-auto p-4">
				<DetectionBuilder key={id} ruleId={isNew ? null : id} initialKind={isKind(requested) ? requested : "threshold"} />
			</div>
		</div>
	);
}

export default function DetectionPage() {
	return (
		<Suspense fallback={<Loading />}>
			<DetectionScreen />
		</Suspense>
	);
}
