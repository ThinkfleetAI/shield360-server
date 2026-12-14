import { withRouteAccess } from "@/lib/access/route-access";
import { RED_TEAM_SCENARIOS } from "@/lib/red-team/catalog";
import { redTeamContext } from "@/lib/red-team/context";
import { errorResponse, NO_STORE } from "@/lib/red-team/http";
import { RED_TEAM_LIMITS } from "@/lib/red-team/scope";
import { getSettings, listRuns, listTargets, scoreTrend } from "@/lib/red-team/store";

export const dynamic = "force-dynamic";

// SHIELD: red team (Security → Application security → Red team).
// GET /api/red-team  the organization's switch, this environment's verified
//     hosts, its latest runs with their verdicts, the score trend, and the
//     attack library (ids, categories, severities, MITRE ids, the layers
//     expected to catch each). Never a run's signing key.

async function GETHandler(request: Request) {
	const c = await redTeamContext(request);
	if (c.denied) return c.denied;
	try {
		const [settings, targets, runs, trend] = await Promise.all([getSettings(c.organisationId), listTargets(c), listRuns(c), scoreTrend(c)]);
		const scenarios = RED_TEAM_SCENARIOS.map(({ id, category, severity, mitre, expected, needs, defaultOn }) => ({ id, category, severity, mitre, expected, needs, defaultOn }));
		return Response.json({ settings, targets, runs, trend, scenarios, limits: RED_TEAM_LIMITS }, { headers: NO_STORE });
	} catch (err) {
		return errorResponse(err);
	}
}

export const GET = withRouteAccess("red_team.read", GETHandler);
