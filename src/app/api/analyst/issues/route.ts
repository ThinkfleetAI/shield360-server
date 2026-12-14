import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { handleCreate, handleList } from "@/lib/platform/analyst/issue/server";

export const dynamic = "force-dynamic";

// SHIELD: Investigate an issue (lib/platform/analyst/issue/server.ts).
// GET  /api/analyst/issues — the caller's investigations and the ones shared with them.
// POST /api/analyst/issues — { question, scope, workspace? }: start one.

export const GET = withRouteAccess("analyst.read", handleList, { requireDbConfig: true });
export const POST = withRouteAccess("analyst.manage", withDemoReadOnly(handleCreate, { ai: true }), { requireDbConfig: true });
