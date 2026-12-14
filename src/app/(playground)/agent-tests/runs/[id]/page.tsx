"use client";
import { use } from "react";

import RunDetailPage from "@/components/(playground)/agent-tests/run-detail-page";

export default function AgentTestRunRoute(props: { params: Promise<{ id: string }> }) {
	// SHIELD: Next.js 15 — params arrive as a promise.
	const params = use(props.params);
	return <RunDetailPage runId={params.id} />;
}
