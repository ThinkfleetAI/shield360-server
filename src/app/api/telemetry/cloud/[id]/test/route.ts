import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleTest } from "@/lib/platform/cloud-metrics/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: cloud metrics — POST /api/telemetry/cloud/{id}/test: a cheap read that proves the credentials work; nothing is written.

export const POST = withResolvedParams(withRouteAccess("connector.manage", withAudit(handleTest)));
