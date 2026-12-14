"use client";

import { useParams } from "next/navigation";
import ProblemDetail from "@/components/(playground)/problems/problem-detail";

// SHIELD: problems — one problem: root cause, blast radius, timeline and actions.
export default function TelemetryProblemPage() {
	const params = useParams<{ id: string }>();
	return <ProblemDetail id={String(params?.id ?? "")} />;
}
