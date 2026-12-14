import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { isEntityType } from "@/lib/security/risk/score";
import { entityRisk, riskView } from "@/lib/security/risk/store";

export const dynamic = "force-dynamic";

// SHIELD: risk scoring (Security → Respond → Risk) — GET the riskiest
// entities of the current environment (?type=client_network|person|agent|app),
// each with its 0-100 score and the factors behind it. When the scores are
// older than the scoring cadence (or there are none yet), the environment is
// scored first (claimed, so two readers never score it twice). People are
// pseudonyms; client networks are /24 or /48, never one address.
// ?type=&key= answers one entity's score ({ entity }, null when it has none),
// for an entity panel.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const type = params.get("type") || null;
	if (type && !isEntityType(type)) return badField("type");
	const key = params.get("key");
	if (key !== null && (!type || !key.trim() || key.length > 200)) return badField("key");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const { claimPass, SCORE_EVERY_MS } = await import("@/lib/security/automation/cron");
	if (await claimPass(caller.env.databaseConfigId, "scoredAt", SCORE_EVERY_MS, new Date()).catch(() => false)) {
		const { scoreEnvironment } = await import("@/lib/security/risk/store");
		const { playbooksOnRisk } = await import("@/lib/security/playbooks/hook");
		await scoreEnvironment(caller.env, new Date(), { onScore: (env, entity, previous) => playbooksOnRisk(env, entity, previous) }).catch(() => undefined);
	}
	if (key !== null && type && isEntityType(type)) return Response.json({ entity: await entityRisk(caller.env.databaseConfigId, type, key.trim()) }, { headers: NO_STORE });
	return Response.json(await riskView(caller.env.databaseConfigId, type && isEntityType(type) ? type : null), { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
