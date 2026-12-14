// SHIELD: Copilot integration — tool definitions Copilot Studio accepts.
import { copilotSchema, copilotToolName, forCopilot, profileOf } from "@/lib/platform/agent-gateway/copilot-schema";

describe("Copilot-safe tool names", () => {
	it("keep letters, digits, _ and -, and map the service dot reversibly", () => {
		expect(copilotToolName("github.create_issue")).toBe("github__create_issue");
		expect(copilotToolName("contexts.read_document")).toBe("contexts__read_document");
		expect(copilotToolName("weird name/with:chars")).toBe("weird_name_with_chars");
		expect(copilotToolName("x".repeat(100))).toHaveLength(64);
	});

	it("are chosen by ?profile=copilot", () => {
		expect(profileOf("https://app.example/api/mcp?profile=copilot")).toBe("copilot");
		expect(profileOf("https://app.example/api/mcp")).toBe("default");
		expect(profileOf("not a url")).toBe("default");
	});
});

describe("Copilot-safe input schemas", () => {
	it("inline local references, so the tool is not filtered out", () => {
		const schema = copilotSchema({
			$schema: "https://json-schema.org/draft/2020-12/schema",
			type: "object",
			properties: { owner: { $ref: "#/$defs/user" }, labels: { type: "array", items: { $ref: "#/definitions/label" } } },
			$defs: { user: { type: "object", properties: { login: { type: "string" } } } },
			definitions: { label: { type: "string", description: "A label" } },
		});
		expect(JSON.stringify(schema)).not.toContain("$ref");
		expect(JSON.stringify(schema)).not.toContain("$defs");
		expect(schema).toMatchObject({
			type: "object",
			properties: { owner: { type: "object", properties: { login: { type: "string" } } }, labels: { type: "array", items: { type: "string", description: "A label" } } },
		});
	});

	it("survives cycles and remote references", () => {
		const schema = copilotSchema({ type: "object", properties: { node: { $ref: "#/$defs/node" }, ext: { $ref: "https://example/schema.json" } }, $defs: { node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } } } });
		expect(JSON.stringify(schema)).not.toContain("$ref");
		expect(schema.properties).toHaveProperty("ext.type", "string");
	});

	it("uses single types and inclusive numeric bounds", () => {
		const schema = copilotSchema({
			type: "object",
			properties: {
				count: { type: ["integer", "null"], exclusiveMinimum: 0, exclusiveMaximum: 100 },
				note: { anyOf: [{ type: "string" }, { type: "null" }], description: "optional" },
			},
		});
		expect(schema.properties).toEqual({ count: { type: "integer", minimum: 0, maximum: 100 }, note: { type: "string", description: "optional" } });
	});

	it("always gives an object with properties", () => {
		expect(copilotSchema(undefined)).toEqual({ type: "object", properties: {} });
		expect(copilotSchema({ type: "string" })).toMatchObject({ type: "object", properties: {} });
	});

	it("keeps tool annotations", () => {
		expect(forCopilot({ name: "find_tools", description: "d", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } })).toEqual({
			name: "find_tools",
			description: "d",
			inputSchema: { type: "object", properties: {} },
			annotations: { readOnlyHint: true },
		});
	});
});
