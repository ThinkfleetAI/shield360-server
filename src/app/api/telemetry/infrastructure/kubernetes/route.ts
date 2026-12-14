import { withRouteAccess } from "@/lib/access/route-access";
import { withAlertScope } from "@/lib/alerts/route";
import { kubeOverview } from "@/lib/infrastructure/kube-read";
import { isInfraRange } from "@/lib/infrastructure/shared";

export const dynamic = "force-dynamic";

// SHIELD: infrastructure — the Kubernetes nodes, namespaces, workloads and
// pods of the caller's project and environment, from kubelet metrics.
// GET /api/telemetry/infrastructure/kubernetes?range=1h|6h|24h|7d

async function GETHandler(request: Request) {
	const range = new URL(request.url).searchParams.get("range");
	return withAlertScope(request, (scope) => kubeOverview(scope.databaseConfigId, isInfraRange(range) ? range : "1h"));
}

export const GET = withRouteAccess("observability.read", GETHandler);
