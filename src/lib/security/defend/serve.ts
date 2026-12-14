import { getEdgeSettings } from "@/lib/platform/edge/store";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { edgeAccessVersion } from "@/lib/platform/response-rules/delivery";
import { withResponseDecisions } from "@/lib/platform/response-rules/policy";
import { activeDecisions } from "@/lib/platform/response-rules/store";
import { edgeWafWithRules, ruleSetInForce } from "@/lib/security/rules/serve";
import { defendPolicyBody, listsOf, type DefendPolicyBody } from "./policy";
import { getDefendSettings } from "./store";

// SHIELD: Defend — one app's policy body, read from the stores the way Edge's
// policy is: the rule set in force, and the access lists exactly as Edge is
// sent them (so the decisions feed's version and the policy's agree with
// Edge's own decisions refresh).

export async function readDefendPolicyBody(databaseConfigId: string, app: string, managed: boolean): Promise<DefendPolicyBody> {
	const settings = await getDefendSettings(databaseConfigId);
	if (!managed) return defendPolicyBody({ app, managed, set: null, ourPeople: [], lists: null, settings });
	const [edge, decisions, stored] = await Promise.all([getEdgeSettings(databaseConfigId), activeDecisions(databaseConfigId), ruleSetInForce(databaseConfigId)]);
	const edgeWaf = edgeWafPolicy(await edgeWafWithRules(databaseConfigId, withResponseDecisions(edge.waf, decisions), stored));
	let ourPeople: string[] = [];
	if (stored?.set.rules.some((r) => r.enabled && r.source.kind === "our_people")) {
		const { consoleAddresses, environmentOf } = await import("@/lib/platform/response-rules/store");
		const env = await environmentOf(databaseConfigId);
		ourPeople = env ? Array.from(await consoleAddresses(env.organisationId)) : [];
	}
	let body = defendPolicyBody({ app, managed, set: stored?.set ?? null, ourPeople, lists: listsOf(edgeWaf, edgeAccessVersion(edgeWaf)), settings });
	// SHIELD: protection triangle — Defend verifies Edge's context header (client type, trap level) with the RASP config's key.
	const { edgeContextSection } = await import("@/lib/platform/edge/context-keys");
	const edgeContext = await edgeContextSection(databaseConfigId).catch(() => undefined);
	if (edgeContext) body = { ...body, edgeContext };
	// SHIELD: Defend traps — the same honeypot secret and mode Edge gets, so a crumb one layer served is recognized by the other.
	const { edgeHoneypotsFor } = await import("@/lib/platform/edge/honeypots-store");
	const honeypots = await edgeHoneypotsFor(databaseConfigId).catch(() => undefined);
	return honeypots?.enabled === true && typeof honeypots.secret === "string" ? { ...body, honeypots: { enabled: true, mode: honeypots.mode, secret: honeypots.secret } } : body;
}
