import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { listLegacyCustomRules } from "@/lib/security/rasp/custom-rules-store";
import { rulesCaller } from "@/lib/security/rules/http";
import { readHits } from "@/lib/security/rules/read";
import { getRuleSet } from "@/lib/security/rules/store";

export const dynamic = "force-dynamic";

// SHIELD: security rules engine — GET /api/security/rules/hits: what each rule
// matched over the last 24 hours (one bounded Edge read and one RASP read for
// the whole page), and what the SDKs reported for RASP's own custom rules.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const dbId = caller.env.databaseConfigId;
	const [stored, own] = await Promise.all([getRuleSet(dbId), caller.canReadRasp ? listLegacyCustomRules(dbId).catch(() => null) : Promise.resolve(null)]);
	return Response.json(await readHits(dbId, stored.set.rules, own?.rules.map((r) => r.id) ?? []), { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
