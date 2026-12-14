"use client";

import { Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import AllDetections from "@/components/(playground)/detections/all-detections";
import { detectionSourcesOf, detectionsHref } from "@/lib/detections/links";

// SHIELD: All detections — Security → Detections: every source in one list.
// SHIELD: security consolidation — the one list (the hub's tabs are its
// sources now); ?source=a,b narrows it, and the chips keep it in the address.
function DetectionsBody() {
	const params = useSearchParams();
	const router = useRouter();
	return <AllDetections initialSources={detectionSourcesOf(params?.get("source"))} onSources={(next) => router.replace(detectionsHref(next), { scroll: false })} />;
}

export default function DetectionsPage() {
	return (
		<Suspense fallback={null}>
			<DetectionsBody />
		</Suspense>
	);
}
