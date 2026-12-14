import { withRouteAccess } from "@/lib/access/route-access";
import { readFlagJson, withFlagScope } from "@/lib/platform/flags/scope";
import { createSchedule, listSchedules } from "@/lib/platform/flags/schedules";

export const dynamic = "force-dynamic";

// SHIELD: feature flags — scheduled rollouts of the caller's current environment.
//
// GET  /api/flags/schedules[?flagId=] — schedules, newest first, with each step's outcome.
// POST /api/flags/schedules — { flagId, name?, steps: [{ at, action }], changeComment? }.
//      Each step is applied at its time by the flags job, through change control.

async function GETHandler(request: Request) {
	const flagId = new URL(request.url).searchParams.get("flagId") ?? undefined;
	return withFlagScope(request, async (scope) => ({ schedules: await listSchedules(scope.databaseConfigId, flagId || undefined), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readFlagJson(request);
	if (bad) return bad;
	return withFlagScope(request, (scope) => createSchedule(scope, body), 201);
}

export const GET = withRouteAccess("flags.read", GETHandler);
export const POST = withRouteAccess("flags.manage", POSTHandler);
