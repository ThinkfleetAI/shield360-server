// SHIELD: Copilot integration — the Microsoft 365 Copilot agent package
// (copilot-agent/) stays in step with the server it calls.
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { parse } from "yaml";
import getMessage from "@/constants/messages";
import { PROHIBITED_PRACTICES } from "@/lib/platform/governance/eu-ai-act/types";

const PACKAGE = join(__dirname, "../../../../../../../copilot-agent/appPackage");
const API = join(__dirname, "../../../../app/api/copilot/v1");
const read = (file: string) => readFileSync(join(PACKAGE, file), "utf8");

describe("the Shield360 Copilot agent package", () => {
	const manifest = JSON.parse(read("manifest.json"));
	const agent = JSON.parse(read("declarativeAgent.json"));
	const plugin = JSON.parse(read("ai-plugin.json"));
	const openapi = read("apiSpecificationFile/openapi.yaml");

	it("wires the declarative agent and the plugin together", () => {
		expect(manifest.copilotAgents.declarativeAgents[0].file).toBe("declarativeAgent.json");
		expect(agent.actions.map((a: { file: string }) => a.file)).toEqual(["ai-plugin.json"]);
		expect(plugin.runtimes[0].spec.url).toBe("apiSpecificationFile/openapi.yaml");
		expect(plugin.runtimes[0].auth.type).toBe("OAuthPluginVault");
	});

	it("keeps within Microsoft's limits", () => {
		expect(agent.name.length).toBeLessThanOrEqual(100);
		expect(agent.description.length).toBeLessThanOrEqual(1000);
		expect(agent.instructions.length).toBeLessThanOrEqual(8000);
		expect(agent.conversation_starters.length).toBeLessThanOrEqual(12);
		expect(plugin.namespace).toMatch(/^[A-Za-z0-9]+$/);
		expect(plugin.functions.length).toBeLessThanOrEqual(10);
	});

	it("names every function after an operationId, and runs each", () => {
		const operationIds = Array.from(openapi.matchAll(/operationId:\s*(\S+)/g)).map((m) => m[1]);
		const functions = plugin.functions.map((f: { name: string }) => f.name);
		expect(functions.every((n: string) => /^[A-Za-z0-9_]+$/.test(n))).toBe(true);
		expect([...functions].sort()).toEqual([...operationIds].sort());
		expect([...plugin.runtimes[0].run_for_functions].sort()).toEqual([...functions].sort());
	});

	it("describes only endpoints the server has", () => {
		const paths = Array.from(openapi.matchAll(/^  (\/[a-z-]+):$/gm)).map((m) => m[1]);
		expect(paths.length).toBe(5);
		for (const path of paths) expect(existsSync(join(API, path, "route.ts"))).toBe(true);
		expect(openapi).toContain("url: ${{SHIELD360_URL}}/api/copilot/v1");
		expect(openapi).toContain("authorizationUrl: ${{SHIELD360_URL}}/api/mcp/oauth/authorize");
	});

	// SHIELD: EU AI Act Art. 5 — Copilot asks the screening in Shield360's own words.
	it("asks the eight screening questions exactly as the message catalog words them, in order, as required yes/no answers", () => {
		const spec = parse(openapi.replace(/\$\{\{[A-Z0-9_]+\}\}/g, "https://x"));
		const schema = spec.paths["/access-requests"].post.requestBody.content["application/json"].schema;
		const keys = Object.keys(schema.properties).filter((k) => (PROHIBITED_PRACTICES as readonly string[]).includes(k));
		expect(keys).toEqual([...PROHIBITED_PRACTICES]);
		for (const key of PROHIBITED_PRACTICES) {
			expect(schema.properties[key]).toEqual({ type: "boolean", description: getMessage().EU_PROHIBITED_QUESTIONS[key] });
			expect(schema.required).toContain(key);
		}
		const fn = plugin.functions.find((f: { name: string }) => f.name === "requestAccess");
		for (const key of PROHIBITED_PRACTICES) expect(fn.capabilities.confirmation.body).toContain(`{{function.parameters.${key}}}`);
		expect(JSON.stringify(fn.capabilities.response_semantics.static_template)).toContain("${linkTitle}");
	});

	it("ships icons of the sizes Teams asks for", () => {
		const size = (file: string) => {
			const png = readFileSync(join(PACKAGE, file));
			return [png.readUInt32BE(16), png.readUInt32BE(20)];
		};
		expect(size("color.png")).toEqual([192, 192]);
		expect(size("outline.png")).toEqual([32, 32]);
	});
});
