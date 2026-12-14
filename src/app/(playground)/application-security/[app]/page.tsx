"use client";

import { useParams } from "next/navigation";
import { Suspense } from "react";
import AppDetail from "@/components/(playground)/application-security/app-detail";
import IntermediateState from "@/components/(playground)/intermediate-state";

/** The URL's app name; a segment that is not valid percent-encoding is left as it is. */
function appName(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

// SHIELD: Application security — one app.
export default function ApplicationSecurityAppPage() {
	const params = useParams<{ app: string }>();
	return (
		<Suspense fallback={<IntermediateState type="loading" />}>
			<AppDetail key={params.app} app={appName(params.app)} />
		</Suspense>
	);
}
