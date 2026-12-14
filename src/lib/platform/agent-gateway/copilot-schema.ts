// SHIELD: Copilot integration — tool definitions Microsoft Copilot can use.
//
// Copilot Studio reads each MCP tool's name, description and input schema,
// and is stricter than the JSON Schema an MCP server may legally send
// (learn.microsoft.com/microsoft-copilot-studio/mcp-troubleshooting):
//
//   - a tool with a reference-type input ($ref) is filtered out;
//   - a `type` that is an array of types truncates the schema;
//   - a numeric `exclusiveMinimum` (rather than a boolean) fails to parse;
//   - enums are read as plain strings.
//
// Microsoft 365 Copilot plugins further want names of letters, digits and
// underscores. The gateway's tool names are "<service>.<tool>". With the
// Copilot profile (/api/mcp?profile=copilot) tools are listed with
// Copilot-safe names and schemas; calls are accepted by either name.

export type GatewayProfile = "default" | "copilot";

export function profileOf(url: string): GatewayProfile {
	try {
		return new URL(url).searchParams.get("profile") === "copilot" ? "copilot" : "default";
	} catch {
		return "default";
	}
}

/** "github.create_issue" → "github__create_issue"; anything outside [A-Za-z0-9_-] becomes "_". */
export function copilotToolName(name: string): string {
	return name
		.replace(/\./g, "__")
		.replace(/[^A-Za-z0-9_-]/g, "_")
		.slice(0, 64);
}

const MAX_DEPTH = 12;
const DROP = new Set(["$schema", "$id", "$comment", "$defs", "definitions", "$anchor", "$dynamicRef", "$dynamicAnchor"]);

type Schema = Record<string, unknown>;

function resolveRef(ref: string, root: Schema): Schema | null {
	const match = /^#\/(\$defs|definitions)\/([^/]+)$/.exec(ref);
	if (!match) return null;
	const defs = root[match[1]];
	if (!defs || typeof defs !== "object") return null;
	const target = (defs as Record<string, unknown>)[decodeURIComponent(match[2])];
	return target && typeof target === "object" && !Array.isArray(target) ? (target as Schema) : null;
}

function isNullSchema(s: unknown): boolean {
	return !!s && typeof s === "object" && (s as Schema).type === "null";
}

function simplify(node: unknown, root: Schema, depth: number, seen: Set<string>): unknown {
	if (Array.isArray(node)) return node.map((item) => simplify(item, root, depth + 1, seen));
	if (!node || typeof node !== "object") return node;
	if (depth > MAX_DEPTH) return { type: "object" };
	let schema = node as Schema;

	// Inline local references; anything else (or a cycle) becomes a free-form value.
	if (typeof schema.$ref === "string") {
		const ref = schema.$ref;
		const target = seen.has(ref) ? null : resolveRef(ref, root);
		if (!target) {
			const { $ref: _ref, ...rest } = schema;
			void _ref;
			return simplify({ type: "string", ...rest }, root, depth + 1, seen);
		}
		const { $ref: _ref, ...rest } = schema;
		void _ref;
		const next = new Set(seen).add(ref);
		return simplify({ ...target, ...rest }, root, depth + 1, next);
	}

	// anyOf/oneOf of one thing or null: the thing.
	for (const key of ["anyOf", "oneOf"] as const) {
		const options = schema[key];
		if (Array.isArray(options)) {
			const real = options.filter((o) => !isNullSchema(o));
			if (real.length === 1) {
				const { [key]: _drop, ...rest } = schema;
				void _drop;
				schema = { ...(real[0] as Schema), ...rest };
			}
		}
	}

	const out: Schema = {};
	for (const [key, value] of Object.entries(schema)) {
		if (DROP.has(key)) continue;
		if (key === "type" && Array.isArray(value)) {
			const types = value.filter((t) => t !== "null");
			out.type = typeof types[0] === "string" ? types[0] : "string";
			continue;
		}
		if ((key === "exclusiveMinimum" || key === "exclusiveMaximum") && typeof value === "number") {
			// Draft 6+ numeric bounds as the inclusive kind Copilot Studio parses.
			out[key === "exclusiveMinimum" ? "minimum" : "maximum"] = value;
			continue;
		}
		if (key === "properties" && value && typeof value === "object" && !Array.isArray(value)) {
			out.properties = Object.fromEntries(Object.entries(value as Schema).map(([k, v]) => [k, simplify(v, root, depth + 1, seen)]));
			continue;
		}
		out[key] = typeof value === "object" && value !== null ? simplify(value, root, depth + 1, seen) : value;
	}
	return out;
}

/** An input schema Copilot Studio accepts: an object, no references, single types. */
export function copilotSchema(schema: unknown): Schema {
	const root = schema && typeof schema === "object" && !Array.isArray(schema) ? (schema as Schema) : {};
	const simple = simplify(root, root, 0, new Set()) as Schema;
	if (simple.type !== "object") simple.type = "object";
	if (!simple.properties || typeof simple.properties !== "object") simple.properties = {};
	return simple;
}

export type ListedTool = { name: string; description: string; inputSchema: unknown; annotations?: Record<string, unknown> };

export function forCopilot(tool: ListedTool): ListedTool {
	return { ...tool, name: copilotToolName(tool.name), inputSchema: copilotSchema(tool.inputSchema) };
}
