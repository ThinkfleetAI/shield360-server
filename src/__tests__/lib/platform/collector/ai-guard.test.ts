import {
	AI_GUARD_KINDS,
	AI_VENDOR_ID,
	AI_WEB_HOSTS,
	AI_WEB_VENDORS,
	aiGuardKindsOf,
	aiGuardOf,
	aiToolsOf,
	MAX_AI_TOOLS,
	parseAiGuardKinds,
	parseAiTools,
	stableJson,
} from "@/lib/platform/collector/ai-guard";
import { vendorForService } from "@/lib/platform/collector/ai-catalog";

// SHIELD: the browser extension's policy vocabulary.

describe("AI guard kinds", () => {
	it("is exactly the canonical kinds", () => {
		expect([...AI_GUARD_KINDS].sort()).toEqual(
			[
				"api_key",
				"private_key",
				"password",
				"connection_string",
				"ssn",
				"payment_card",
				"token",
				"cloud_credential",
				"email",
				"phone",
				"iban",
				"ip_address",
			].sort()
		);
	});

	it("accepts known kinds with known actions, as an object or JSON text", () => {
		expect(parseAiGuardKinds({ private_key: "block", email: "warn" })).toEqual({ private_key: "block", email: "warn" });
		expect(parseAiGuardKinds('{"ssn":"mask"}')).toEqual({ ssn: "mask" });
		expect(parseAiGuardKinds({})).toEqual({});
	});

	it.each([
		["bad JSON", "{nope"],
		["an array", ["ssn"]],
		["null", null],
		["an unknown kind", { social: "block" }],
		["a kind in another spelling", { "credit-card": "block" }],
		["an unknown action", { ssn: "delete" }],
		["an action from the tools list", { ssn: "allow" }],
		["a non-string action", { ssn: 1 }],
		["a prototype key", JSON.parse('{"__proto__":"block"}')],
	])("refuses %s", (_label, input) => {
		expect(parseAiGuardKinds(input)).toBeNull();
	});
});

describe("AI tools", () => {
	it("accepts vendor slugs and default", () => {
		expect(parseAiTools({ openai: "allow", deepseek: "block", default: "warn" })).toEqual({ openai: "allow", deepseek: "block", default: "warn" });
		expect(parseAiTools('{"anthropic":"allow"}')).toEqual({ anthropic: "allow" });
	});

	it.each([
		["bad JSON", "{"],
		["an uppercase vendor", { OpenAI: "allow" }],
		["a vendor with a dot", { "chatgpt.com": "block" }],
		["a vendor that is too long", { ["a".repeat(41)]: "block" }],
		["an empty vendor", { "": "block" }],
		["an unknown action", { openai: "maybe" }],
		["a guard action", { openai: "mask" }],
		["an array", [["openai", "allow"]]],
	])("refuses %s", (_label, input) => {
		expect(parseAiTools(input)).toBeNull();
	});

	it("refuses more entries than anyone writes by hand", () => {
		const many = Object.fromEntries(Array.from({ length: MAX_AI_TOOLS + 1 }, (_, i) => [`v${i}`, "block"]));
		expect(parseAiTools(many)).toBeNull();
	});
});

describe("stored values", () => {
	it("reads an unknown stored action as the strictest, and a missing one as off", () => {
		expect(aiGuardOf(null)).toBe("off");
		expect(aiGuardOf("mask")).toBe("mask");
		expect(aiGuardOf("legacy")).toBe("block");
	});

	it("drops unknown kinds and reads unknown actions as block", () => {
		expect(aiGuardKindsOf('{"ssn":"weird","social":"off","email":"warn"}')).toEqual({ ssn: "block", email: "warn" });
		expect(aiGuardKindsOf("not json")).toEqual({});
		expect(aiGuardKindsOf(null)).toEqual({});
	});

	it("drops malformed vendors and reads unknown actions as block", () => {
		expect(aiToolsOf('{"openai":"allow","Bad Vendor":"allow","xai":"??","default":"warn"}')).toEqual({ openai: "allow", xai: "block", default: "warn" });
		expect(aiToolsOf("[]")).toEqual({});
	});

	it("compares maps regardless of key order", () => {
		expect(stableJson({ b: "1", a: "2" })).toBe(stableJson({ a: "2", b: "1" }));
	});
});

describe("AI web hosts", () => {
	it("names each vendor by a valid id with at least one bare hostname", () => {
		expect(AI_WEB_VENDORS.length).toBeGreaterThan(0);
		for (const vendor of AI_WEB_VENDORS) {
			expect(vendor).toMatch(AI_VENDOR_ID);
			expect(AI_WEB_HOSTS[vendor].length).toBeGreaterThan(0);
			for (const host of AI_WEB_HOSTS[vendor]) expect(host).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
		}
	});

	it("maps the chat sites to the vendors the catalog uses", () => {
		expect(AI_WEB_HOSTS.openai).toEqual(expect.arrayContaining(["chatgpt.com", "chat.openai.com"]));
		expect(AI_WEB_HOSTS.anthropic).toContain("claude.ai");
		expect(AI_WEB_HOSTS.google).toContain("gemini.google.com");
		expect(AI_WEB_HOSTS.microsoft).toContain("copilot.microsoft.com");
		expect(AI_WEB_HOSTS.quora).toContain("poe.com");
		expect(AI_WEB_HOSTS.xai).toContain("grok.com");
		// The same product resolves to the same vendor in Shadow AI.
		expect(vendorForService("ChatGPT")).toBe("openai");
		expect(vendorForService("Claude")).toBe("anthropic");
		expect(vendorForService("Gemini")).toBe("google");
		expect(vendorForService("Microsoft Copilot")).toBe("microsoft");
		expect(vendorForService("Poe")).toBe("quora");
		expect(vendorForService("Grok")).toBe("xai");
		expect(vendorForService("DeepSeek")).toBe("deepseek");
		expect(vendorForService("Perplexity")).toBe("perplexity");
	});

	it("lists no host under two vendors", () => {
		const all = AI_WEB_VENDORS.flatMap((vendor) => AI_WEB_HOSTS[vendor]);
		expect(new Set(all).size).toBe(all.length);
	});
});
