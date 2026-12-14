import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { handlePlan } from "@/lib/platform/analyst/issue/server";

export const dynamic = "force-dynamic";

// SHIELD: Investigate an issue — POST /api/analyst/issues/plan { question, tzOffsetMinutes? }:
// the apps, window and focus guessed from the question, for the person to adjust. No model call.

export const POST = withRouteAccess("analyst.manage", withDemoReadOnly(handlePlan, { ai: true }), { requireDbConfig: true });
