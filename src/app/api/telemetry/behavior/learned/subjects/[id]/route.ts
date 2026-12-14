import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { BEHAVIOR_HEADERS, BehaviorError, withBehaviorScope } from "@/lib/behavior/scope";
import { toSubjectView } from "@/lib/behavior/traffic/provider";
import { getLearnState, getProfileById, listPatterns, listProfiles } from "@/lib/behavior/traffic/store";
// SHIELD: Next.js 15 — params arrive as a promise; the handler gets them resolved.
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/telemetry/behavior/learned/subjects/<id>
//
// SHIELD: behavior learning — one learned subject of the caller's current
// environment: what is normal, its prediction against actual, its routes (for
// an app) and its behaviors. A subject of another environment is not found.

type Context = { params?: { id?: string } | Promise<{ id?: string }> };
const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = (await context?.params)?.id;
	if (typeof id !== "string" || !ID.test(id)) return Response.json({ err: m.BEHAVIOR_ERROR_INVALID_ID }, { status: 400, headers: BEHAVIOR_HEADERS });
	return withBehaviorScope(request, async (scope) => {
		const stored = await getProfileById(scope.databaseConfigId, id);
		if (!stored) throw new BehaviorError(m.BEHAVIOR_ERROR_NOT_FOUND, 404);
		const now = Date.now();
		const state = await getLearnState(scope.databaseConfigId);
		const p = stored.profile;
		const routes =
			p.kind === "app"
				? (await listProfiles(scope.databaseConfigId, ["route"], 400)).filter((r) => r.profile.app === p.app && r.profile.source === p.source).slice(0, 25).map((r) => toSubjectView(r, now, state.gaps))
				: [];
		const patterns = (await listPatterns(scope.databaseConfigId, { limit: 100 })).filter((x) => x.subjectKey === p.key || (p.kind === "app" && x.app === p.app));
		return { subject: toSubjectView(stored, now, state.gaps), routes, patterns };
	});
}

export const GET = withResolvedParams(withRouteAccess("observability.read", GETHandler, { requireDbConfig: true }));
