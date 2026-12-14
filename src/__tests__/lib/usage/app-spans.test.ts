/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — which spans of an OTLP trace export can make a
 * service count as a production app, by the usage job's rules, and that only
 * those are ever taken out.
 */
import { appsInTraces, dropRefusedAppSpans, isAiSpan, productionAppOf } from "@/lib/usage/app-spans";

const kv = (key: string, value: string) => ({ key, value: { stringValue: value } });
const ai = (model = "gpt-4o") => ({ name: "chat", attributes: [kv("gen_ai.request.model", model)] });
const plain = () => ({ name: "GET /", attributes: [kv("http.request.method", "GET")] });
const group = (service: string, environment: string | null, spans: unknown[], extra: { key: string; value: unknown }[] = []) => ({
	resource: { attributes: [kv("service.name", service), ...(environment === null ? [] : [kv("deployment.environment", environment)]), ...extra] },
	scopeSpans: [{ scope: { name: "sdk" }, spans }],
});
const exportOf = (...groups: unknown[]) => ({ resourceSpans: groups }) as Record<string, unknown>;

describe("what makes a production app", () => {
	it("is a named service in production, compared trimmed and lower-cased", () => {
		expect(productionAppOf({ "service.name": " Checkout ", "deployment.environment": "PROD" }, false)).toEqual({ key: "checkout", name: "Checkout" });
		expect(productionAppOf({ "service.name": "checkout", "deployment.environment": "staging" }, true)).toBeNull();
		expect(productionAppOf({ "service.name": "", "deployment.environment": "production" }, true)).toBeNull();
	});

	it("takes the environment's own production setting when the SDK sets none", () => {
		expect(productionAppOf({ "service.name": "checkout" }, true)).toEqual({ key: "checkout", name: "checkout" });
		expect(productionAppOf({ "service.name": "checkout", "deployment.environment": "default" }, false)).toBeNull();
	});

	it("never counts people's own tools: the collector and what a collector reported", () => {
		expect(productionAppOf({ "service.name": "shield360-collector", "deployment.environment": "production" }, true)).toBeNull();
		expect(productionAppOf({ "service.name": "claude-code", "deployment.environment": "production", "shield360.collector.id": "c1" }, true)).toBeNull();
	});

	it("is an AI span by the GenAI attributes, vendor names mapped as ingest maps them", () => {
		expect(isAiSpan({ "gen_ai.request.model": "gpt-4o" })).toBe(true);
		expect(isAiSpan({ "gen_ai.operation.name": "chat" })).toBe(true);
		expect(isAiSpan({ "gen_ai.response.finish_reasons": '["stop"]' })).toBe(true);
		expect(isAiSpan({ "gen_ai.response.model": "  " })).toBe(false);
		expect(isAiSpan({ "llm.model_name": "claude" })).toBe(true); // OpenInference
		expect(isAiSpan({ "ai.model.id": "gpt-4o" })).toBe(true); // Vercel AI SDK
		expect(isAiSpan({ "http.request.method": "GET" })).toBe(false);
	});
});

describe("an export", () => {
	it("lists the production apps with AI spans, and how many each has", () => {
		const request = exportOf(group("checkout", "production", [ai(), ai(), plain()]), group("search", "staging", [ai()]), group("web", "production", [plain()]));
		const apps = appsInTraces(request, false);
		expect(Array.from(apps.values())).toEqual([{ key: "checkout", name: "checkout", spans: 2 }]);
	});

	it("takes out only the refused apps' AI spans, and says what is left", () => {
		const request = exportOf(group("checkout", "production", [ai(), plain()]), group("search", "production", [ai()]), group("checkout", "staging", [ai()]));
		const result = dropRefusedAppSpans(request, new Set(["checkout"]), false);
		expect(result).toEqual({ dropped: 1, kept: 3 });
		const groups = request.resourceSpans as { scopeSpans: { spans: { name: string }[] }[] }[];
		expect(groups[0].scopeSpans[0].spans.map((s) => s.name)).toEqual(["GET /"]);
		expect(groups[1].scopeSpans[0].spans).toHaveLength(1);
		// Staging is never refused, whatever the app.
		expect(groups[2].scopeSpans[0].spans).toHaveLength(1);
	});

	it("leaves nothing when every span was a refused app's AI span", () => {
		const request = exportOf(group("checkout", "production", [ai(), ai()]));
		expect(dropRefusedAppSpans(request, new Set(["checkout"]), false)).toEqual({ dropped: 2, kept: 0 });
	});
});
