import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, parseAIAgents, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { EDGE_RULES_OF, edgeCategoryOf } from "@/lib/security/runtime-events/shared";
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
import { EDGE_AGENT_REASON_LABELS, EDGE_REPORT_KIND_LABELS, EDGE_REPORT_RULE_ADVICE, EDGE_REPORT_RULE_LABELS, EDGE_WAF_PACK_TITLES, SCC_CLIENT_KINDS } from "@/constants/messages/en";

// SHIELD: AI attack agents (cli/internal/edge/agents.go) — the console's
// tripwire and deter settings reach Edge as edgeWaf.routes[name].aiAgents,
// checked as strictly as Edge checks them.

describe("Edge AI attack agent settings", () => {
	it("parses the tripwire, deter and Retry-After, and refuses what Edge would", () => {
		expect(parseAIAgents({ tripwire: true, deter: false, retryAfterSeconds: 300 })).toEqual({ tripwire: true, deter: false, retryAfterSeconds: 300, behaviorBlock: null });
		expect(parseAIAgents({})).toBeNull();
		expect(parseAIAgents({ tripwire: "yes" })).toBeNull();
		expect(parseAIAgents({ retryAfterSeconds: 59 })).toBeNull();
		expect(parseAIAgents({ retryAfterSeconds: 86401 })).toBeNull();
		expect(parseAIAgents({ retryAfterSeconds: 1.5 })).toBeNull();
		expect(parseAIAgents([])).toBeNull();
		expect(parseEdgeWaf({ routes: { shop: { aiAgents: { retryAfterSeconds: 10 } } } })).toBeNull();
	});

	it("sends only what is set, on the * route and on named routes", () => {
		const s = parseEdgeWaf({ defaults: { aiAgents: { deter: true } }, routes: { shop: { aiAgents: { tripwire: true, retryAfterSeconds: 600 } } } })!;
		const p = edgeWafPolicy(s)! as { routes: Record<string, { aiAgents?: unknown }> };
		expect(p.routes["*"].aiAgents).toEqual({ deter: true });
		expect(p.routes.shop.aiAgents).toEqual({ tripwire: true, retryAfterSeconds: 600 });
		expect(edgeWafPolicy(emptyEdgeWaf())).toBeUndefined();
	});

	it("carries Block on behavior alone only when set, checked as a boolean", () => {
		expect(parseAIAgents({ behaviorBlock: true })).toEqual({ tripwire: null, deter: null, retryAfterSeconds: null, behaviorBlock: true });
		expect(parseAIAgents({ behaviorBlock: "on" })).toBeNull();
		const s = parseEdgeWaf({ routes: { shop: { aiAgents: { behaviorBlock: false } }, api: { aiAgents: { deter: true } } } })!;
		const p = edgeWafPolicy(s)! as { routes: Record<string, { aiAgents?: unknown }> };
		expect(p.routes.shop.aiAgents).toEqual({ behaviorBlock: false });
		expect(p.routes.api.aiAgents).toEqual({ deter: true });
	});

	it("groups the agent events and labels kinds, reasons and the OAST pack", () => {
		expect(EDGE_RULES_OF.ai_agents).toEqual(["agent.suspected", "agent.blocked", "agent.tripwire"]);
		for (const r of EDGE_RULES_OF.ai_agents) {
			expect(edgeCategoryOf(r)).toBe("ai_agents");
			expect(EDGE_REPORT_RULE_LABELS[r]).toBeTruthy();
			expect(EDGE_REPORT_RULE_ADVICE[r]).toBeTruthy();
		}
		expect(EDGE_REPORT_KIND_LABELS.ai_attack_agent).toBeTruthy();
		expect(SCC_CLIENT_KINDS.ai_attack_agent).toBeTruthy();
		expect(Object.keys(EDGE_AGENT_REASON_LABELS).sort()).toEqual(["behavior", "fingerprint", "oast", "tripwire"]);
		const pack = getEdgeRulePacks().find((p) => p.id === "oast-callback");
		expect(pack?.rules[0]).toContain("@pm ");
		expect(pack?.rules[0]).toContain("id:88000401");
		expect(EDGE_WAF_PACK_TITLES["oast-callback"]).toBeTruthy();
	});
});
