import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleEstimate } from "@/lib/platform/cloud-metrics/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: cloud metrics — POST /api/telemetry/cloud/{id}/estimate: resources per chosen service and the volume pulling them would write; no data points are read.

export const POST = withResolvedParams(withRouteAccess("connector.manage", withAudit(handleEstimate)));
