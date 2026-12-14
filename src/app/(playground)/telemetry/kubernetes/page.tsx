"use client";

import { Suspense } from "react";
import KubernetesPage from "@/components/(playground)/infrastructure/kubernetes-page";

// SHIELD: infrastructure — Kubernetes nodes, namespaces, workloads and pods, a tab of the Telemetry hub.
export default function TelemetryKubernetesPage() {
	return (
		<Suspense>
			<KubernetesPage />
		</Suspense>
	);
}
