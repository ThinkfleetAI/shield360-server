import YAML from "yaml";
import { AgentGatewayError } from "./identity";

// Wrapping a REST API as tools, from its OpenAPI description.
//
// Each operation becomes a tool: its name from operationId (or method and
// path), its description from summary and description, and one input schema
// holding the path, query and header parameters plus a `body` for the JSON
// request body. Calling the tool fills the path, adds the query and sends the
// body — the API itself never learns the agent exists; it sees Shield360 with
// the credential the administrator configured.

export type HttpOperation = {
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	path: string;
	params: { name: string; in: "path" | "query" | "header" }[];
	hasBody: boolean;
};

export type ApiTool = {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	http: HttpOperation;
};

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MAX_OPERATIONS = 300;
const MAX_REF_DEPTH = 8;
const BODY_KEY = "body";

type Json = Record<string, unknown>;

export function parseSpec(text: string): Json {
	const trimmed = text.trim();
	if (!trimmed) throw new AgentGatewayError("The OpenAPI description is empty.");
	let spec: unknown;
	try {
		spec = trimmed.startsWith("{") ? JSON.parse(trimmed) : YAML.parse(trimmed);
	} catch {
		throw new AgentGatewayError("The OpenAPI description is neither valid JSON nor YAML.");
	}
	if (!spec || typeof spec !== "object") throw new AgentGatewayError("That is not an OpenAPI description.");
	const version = String((spec as Json).openapi || "");
	if (!version.startsWith("3.")) {
		throw new AgentGatewayError("Only OpenAPI 3.x is supported; convert Swagger 2 documents first.");
	}
	return spec as Json;
}

/** Follows local "#/..." references, with a depth limit and cycle guard. */
function resolve(node: unknown, root: Json, depth = 0, seen: Set<string> = new Set()): unknown {
	if (depth > MAX_REF_DEPTH || !node || typeof node !== "object") return node;
	if (Array.isArray(node)) return node.map((item) => resolve(item, root, depth + 1, seen));
	const ref = (node as Json).$ref;
	if (typeof ref === "string") {
		if (!ref.startsWith("#/") || seen.has(ref)) return {};
		const target = ref
			.slice(2)
			.split("/")
			.map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"))
			.reduce<unknown>((at, key) => (at && typeof at === "object" ? (at as Json)[key] : undefined), root);
		return resolve(target, root, depth + 1, new Set([...Array.from(seen), ref]));
	}
	const out: Json = {};
	for (const [key, value] of Object.entries(node as Json)) out[key] = resolve(value, root, depth + 1, seen);
	return out;
}

function toolName(operationId: unknown, method: string, path: string, taken: Set<string>): string {
	const base = (typeof operationId === "string" && operationId.trim() ? operationId : `${method}_${path}`)
		.replace(/[{}]/g, "")
		.replace(/[^A-Za-z0-9_-]+/g, "_")
		.replace(/_{2,}/g, "_")
		.replace(/^_+|_+$/g, "")
		.slice(0, 60) || `${method}_op`;
	let name = base;
	for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
	taken.add(name);
	return name;
}

/** The API's base URL: as configured, else the spec's first server. */
export function baseUrlFor(spec: Json, configured: string | undefined, specUrl: string | undefined): string {
	if (configured?.trim()) return configured.trim().replace(/\/+$/, "");
	const servers = Array.isArray(spec.servers) ? (spec.servers as Json[]) : [];
	const first = typeof servers[0]?.url === "string" ? (servers[0].url as string) : "";
	if (!first) throw new AgentGatewayError("The description names no server; enter the API's base URL.");
	try {
		return new URL(first, specUrl || undefined).href.replace(/\/+$/, "");
	} catch {
		throw new AgentGatewayError("The description's server URL is relative; enter the API's base URL.");
	}
}

/**
 * One tool per operation. `readOnly` keeps only GET operations — for an API an
 * agent should be able to look at but never change.
 */
export function toolsFromSpec(spec: Json, { readOnly = false }: { readOnly?: boolean } = {}): ApiTool[] {
	const tools: ApiTool[] = [];
	const taken = new Set<string>();
	const paths = (spec.paths && typeof spec.paths === "object" ? spec.paths : {}) as Json;
	for (const [path, rawItem] of Object.entries(paths)) {
		const item = resolve(rawItem, spec) as Json;
		const shared = Array.isArray(item.parameters) ? (item.parameters as Json[]) : [];
		for (const method of METHODS) {
			if (readOnly && method !== "get") continue;
			const op = item[method] as Json | undefined;
			if (!op || typeof op !== "object") continue;
			if (tools.length >= MAX_OPERATIONS) return tools;

			const properties: Json = {};
			const required: string[] = [];
			const params: HttpOperation["params"] = [];
			const opParams = Array.isArray(op.parameters) ? (op.parameters as Json[]) : [];
			// Operation parameters override path-level ones of the same name and place.
			const merged = new Map<string, Json>();
			for (const p of [...shared, ...opParams]) {
				if (p && typeof p.name === "string" && typeof p.in === "string") merged.set(`${p.in}:${p.name}`, p);
			}
			for (const p of Array.from(merged.values())) {
				const where = p.in as string;
				if (where !== "path" && where !== "query" && where !== "header") continue;
				const name = p.name as string;
				if (name === BODY_KEY) continue;
				properties[name] = {
					...((p.schema as Json) || { type: "string" }),
					...(p.description ? { description: String(p.description).slice(0, 500) } : {}),
				};
				if (p.required || where === "path") required.push(name);
				params.push({ name, in: where });
			}

			const content = ((op.requestBody as Json)?.content || {}) as Json;
			const jsonBody = (content["application/json"] || Object.values(content)[0]) as Json | undefined;
			const hasBody = !!jsonBody;
			if (hasBody) {
				properties[BODY_KEY] = { ...((jsonBody?.schema as Json) || { type: "object" }), description: "The request body." };
				if ((op.requestBody as Json)?.required) required.push(BODY_KEY);
			}

			const summary = [op.summary, op.description].filter((x) => typeof x === "string" && x.trim()).join(" — ");
			tools.push({
				name: toolName(op.operationId, method, path, taken),
				description: `${summary || `${method.toUpperCase()} ${path}`}`.slice(0, 1000),
				inputSchema: { type: "object", properties, ...(required.length ? { required } : {}) },
				http: { method: method.toUpperCase() as HttpOperation["method"], path, params, hasBody },
			});
		}
	}
	return tools;
}

/** The URL, headers and body for one call. Path values are always encoded. */
export function buildRequest(
	baseUrl: string,
	op: HttpOperation,
	args: Record<string, unknown>
): { url: string; headers: Record<string, string>; body?: string } {
	let path = op.path;
	const query = new URLSearchParams();
	const headers: Record<string, string> = {};
	for (const param of op.params) {
		const value = args[param.name];
		if (value === undefined || value === null) {
			if (param.in === "path") throw new AgentGatewayError(`Missing path parameter "${param.name}".`);
			continue;
		}
		const text = typeof value === "object" ? JSON.stringify(value) : String(value);
		if (param.in === "path") path = path.replace(`{${param.name}}`, encodeURIComponent(text));
		else if (param.in === "query") {
			if (Array.isArray(value)) value.forEach((v) => query.append(param.name, String(v)));
			else query.append(param.name, text);
		} else if (/^[A-Za-z0-9-]{1,64}$/.test(param.name) && !/^(authorization|cookie|host)$/i.test(param.name)) {
			// An agent may set documented headers, never the credential or routing ones.
			headers[param.name] = text.replace(/[\r\n]/g, " ");
		}
	}
	if (/\{[^}]+\}/.test(path)) throw new AgentGatewayError("Some path parameters were not given.");
	const qs = query.toString();
	const url = `${baseUrl}${path.startsWith("/") ? "" : "/"}${path}${qs ? `?${qs}` : ""}`;
	if (op.hasBody && args[BODY_KEY] !== undefined) {
		return { url, headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(args[BODY_KEY]) };
	}
	return { url, headers };
}
