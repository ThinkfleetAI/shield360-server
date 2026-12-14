import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { handleCreate, handleList } from "@/lib/platform/cloud-metrics/server";

export const dynamic = "force-dynamic";

// SHIELD: cloud metrics — Engineering's AWS, Azure and Google Cloud monitoring connections.
// GET  /api/telemetry/cloud — the current project's connections (no secrets).
// POST /api/telemetry/cloud — add one { cloud, name, environment?, settings, credentials }; it starts paused.

export const GET = withRouteAccess("observability.read", (request: Request) => handleList(request));
export const POST = withRouteAccess("connector.manage", withAudit((request: Request) => handleCreate(request)));
