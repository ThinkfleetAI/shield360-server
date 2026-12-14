import { aiAppForEdge, emptyAIApp, parseAIApp } from "@/lib/platform/edge/ai-app-settings";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { emptyEdgeWaf, emptyRouteSettings, parseEdgeWaf } from "@/lib/platform/edge/waf-settings";

describe("AI app settings", () => {
	it("accepts what Edge accepts and refuses the rest", () => {
		expect(parseAIApp({ enabled: true, mode: "block", promptFields: ["message", "messages.*.content"], injection: false, maxPromptChars: 8000 })).toEqual({
			enabled: true,
			mode: "block",
			promptFields: ["message", "messages.*.content"],
			injection: false,
			sensitiveData: null,
			maxPromptChars: 8000,
		});
		for (const bad of [
			{ mode: "deny" },
			{ promptFields: ["messages[0]"] },
			{ promptFields: Array.from({ length: 33 }, (_, i) => `f${i}`) },
			{ maxPromptChars: -1 },
			{ maxPromptChars: 1.5 },
			{ enabled: "yes" },
			[],
		]) {
			expect(parseAIApp(bad)).toBeNull();
		}
	});

	it("sends only what is set, and nothing for an empty entry", () => {
		expect(aiAppForEdge(emptyAIApp())).toBeUndefined();
		expect(aiAppForEdge(null)).toBeUndefined();
		expect(aiAppForEdge({ ...emptyAIApp(), enabled: false })).toEqual({ enabled: false });
		expect(aiAppForEdge({ ...emptyAIApp(), maxPromptChars: 0 })).toEqual({ maxPromptChars: 0 });
	});

	it("goes to the named route in the policy, never to every route", () => {
		const waf = emptyEdgeWaf();
		waf.routes.support = { ...emptyRouteSettings(), aiApp: { ...emptyAIApp(), enabled: true, mode: "monitor" } };
		const policy = edgeWafPolicy(waf) as { routes: Record<string, { aiApp?: unknown }> };
		expect(policy.routes.support.aiApp).toEqual({ enabled: true, mode: "monitor" });
		expect(policy.routes["*"]).toBeUndefined();
		expect(parseEdgeWaf({ defaults: { aiApp: { enabled: true } } })).toBeNull();
		expect(parseEdgeWaf({ routes: { support: { aiApp: { enabled: true, mode: "block" } } } })?.routes.support.aiApp?.mode).toBe("block");
	});
});
