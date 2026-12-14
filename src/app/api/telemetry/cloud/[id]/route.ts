import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleDelete, handleUpdate } from "@/lib/platform/cloud-metrics/server";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: cloud metrics — one connection.
// PATCH  /api/telemetry/cloud/{id} — { name?, settings?, credentials?, enabled? }.
// DELETE /api/telemetry/cloud/{id} — disconnect: the connection and its stored credentials are removed.

export const PATCH = withResolvedParams(withRouteAccess("connector.manage", withAudit(handleUpdate)));
export const DELETE = withResolvedParams(withRouteAccess("connector.manage", withAudit(handleDelete)));
