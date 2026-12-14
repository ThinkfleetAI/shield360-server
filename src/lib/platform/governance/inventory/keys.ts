import { AI_DESKTOP_APPS, normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import type { AssetType } from "./types";

// Stable keys for inventory assets.
//
// What people record about an asset (owner, risk, notes) is stored against
// its key, so a key must not change when the facts about the asset do: a
// telemetry application that starts calling tools is still the same
// application, and a model is the same model whichever tool used it.
//
//   tool:<name, letters and digits only>   "tool:claudecode", "tool:chatgpt"
//   model:<model, lower-cased>             "model:gpt-4o"
//   vendor:<vendor id>                     "vendor:openai"
//   api_key:<connector>:<vendor key id>    the vendor's id, never the key
//   gateway:<agent identity id>            an agent registered in the gateway
//   otel:<agent key>                       an application or agent sending traces
//   mcp:<tool resource id>                 an MCP server or API in the gateway
//   app:bundle:<bundle id>                 SHIELD: a program seen on the network, by its macOS bundle
//   app:path:<install path>                SHIELD: ...by where it is installed (home folder as ~)
//   app:runtime:<host>|<path>|<parent>     SHIELD: a generic runtime (python, node…), per machine
//   application:<slug>                     SHIELD: an AI system registered by hand (ai-systems/input.ts)
//   code:<app>                             SHIELD: an app found in code only: its scans list AI components and it sends no traces

const MAX_KEY = 256;

const squash = (value: string) => (value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export const toolKey = (name: string) => `tool:${squash(name)}`;
export const modelKey = (model: string) => `model:${model.trim().toLowerCase()}`;
export const vendorKey = (vendor: string) => `vendor:${normalizeVendor(vendor)}`;
export const apiKeyKey = (source: string, keyId: string) => `api_key:${source}:${keyId}`;
export const gatewayAgentKey = (id: string) => `gateway:${id}`;
export const telemetryKey = (agentKey: string) => `otel:${agentKey}`;
export const mcpKey = (resourceId: string) => `mcp:${resourceId}`;
/** SHIELD: code security — an app known from its scans alone, by the name it was scanned under. */
export const codeAppKey = (app: string) => `code:${app.trim()}`;

/** SHIELD: what a network observation says about the process (shield360_collector_network_observations). */
export type NetworkProcess = {
	process: string;
	path?: string;
	bundleId?: string;
	appName?: string;
	parent?: string;
	host?: string;
};

// Generic language runtimes: the name says which language, not which program.
// The same list as the collector's (netobserve/identity.go isInterpreter).
const RUNTIME = /^(python[0-9.]*w?|pythonw|node|nodejs|java|javaw|dotnet|ruby[0-9.]*|deno|bun|perl[0-9.]*|php[0-9.]*|pwsh|powershell)$/;

export function isGenericRuntime(process: string): boolean {
	return RUNTIME.test((process || "").toLowerCase().replace(/\.exe$/, ""));
}

/**
 * An install path as keyed: slash-separated, lower-cased, and with the home
 * folder written as ~, so the same application installed for two people is
 * one asset and nobody's account name is part of a key.
 */
export function normaliseInstallPath(path: string): string {
	return (path || "")
		.trim()
		.replace(/\\/g, "/")
		.toLowerCase()
		.replace(/^(?:[a-z]:)?\/users\/[^/]+\//, "~/")
		.replace(/^\/home\/[^/]+\//, "~/")
		.replace(/^\/root\//, "~/");
}

const bundleIndex = new Map<string, string>();
const exeIndex = new Map<string, string>();
const nameIndex = new Map<string, string>();
for (const app of AI_DESKTOP_APPS) {
	for (const id of app.bundleIds ?? []) bundleIndex.set(id.toLowerCase(), app.names[0]);
	for (const exe of app.exes ?? []) exeIndex.set(exe.toLowerCase(), app.names[0]);
	for (const name of app.names) nameIndex.set(name.toLowerCase(), app.names[0]);
}

/** The catalog's name for a known AI desktop app, by bundle, executable or name; "" when it is not one. */
export function catalogAppName(p: NetworkProcess, extraApps: Record<string, string> = {}): string {
	const exe = (p.path || "").replace(/\\/g, "/").split("/").pop() || "";
	const known =
		(p.bundleId && bundleIndex.get(p.bundleId.toLowerCase())) ||
		(exe && exeIndex.get(exe.toLowerCase())) ||
		(p.appName && nameIndex.get(p.appName.toLowerCase())) ||
		nameIndex.get((p.process || "").toLowerCase());
	if (known) return known;
	for (const name of [p.appName, p.process]) {
		if (name && Object.prototype.hasOwnProperty.call(extraApps, name)) return name;
	}
	return "";
}

const cap = (key: string) => (key.length > MAX_KEY ? key.slice(0, MAX_KEY) : key);

/**
 * SHIELD: the asset a process seen on the network is, and what to call it.
 *
 * Deduplicated by what identifies a program best: a known AI application is
 * the same asset as its own activity (tool:<name>); otherwise its bundle, then
 * its install path, then its name. A generic runtime (python, node, java,
 * dotnet, ruby…) outside any bundle is keyed by machine, path and the program
 * that started it, so every "python3" everywhere does not become one asset.
 */
export function networkAssetKey(p: NetworkProcess, extraApps: Record<string, string> = {}): { key: string; name: string } {
	const known = catalogAppName(p, extraApps);
	if (known) return { key: toolKey(known), name: known };
	const process = p.process || "unknown process";
	if (p.bundleId) return { key: cap(`app:bundle:${p.bundleId.toLowerCase()}`), name: p.appName || p.bundleId };
	if (isGenericRuntime(process)) {
		const where = normaliseInstallPath(p.path || "") || process.toLowerCase();
		const parent = (p.parent || "").toLowerCase();
		const host = (p.host || "").toLowerCase();
		const label = [process, parent, p.host].filter(Boolean).join(" · ");
		return { key: cap(`app:runtime:${host}|${where}|${parent}`), name: label };
	}
	if (p.path) return { key: cap(`app:path:${normaliseInstallPath(p.path)}`), name: p.appName || process };
	return { key: toolKey(process), name: process };
}

const PREFIX_TYPES: Record<string, AssetType> = {
	tool: "tool",
	model: "model",
	vendor: "vendor",
	api_key: "api_key",
	gateway: "agent",
	mcp: "mcp_server",
	// SHIELD: AI software inventory (installed.ts): an editor extension, and
	// an MCP server configured in an AI client.
	ext: "tool",
	mcpcfg: "mcp_server",
	// SHIELD: programs seen on the network.
	app: "tool",
	// SHIELD: NAIC AI system register — an AI system registered by hand.
	application: "application",
	// SHIELD: code security — an app found in code only.
	code: "application",
};

/** A well-formed asset key: a known prefix and printable text, within the length limit. */
export function isAssetKey(value: unknown): value is string {
	if (typeof value !== "string" || !value || value.length > MAX_KEY) return false;
	// Control characters never belong in a key.
	if (/[\u0000-\u001f\u007f]/.test(value)) return false;
	const colon = value.indexOf(":");
	if (colon <= 0 || colon === value.length - 1) return false;
	const prefix = value.slice(0, colon);
	return prefix === "otel" || prefix in PREFIX_TYPES;
}

/**
 * What a key alone says about an asset no longer seen: its type and a name.
 * An `otel:` key could be an application or an agent; without traces it is
 * listed as an application.
 */
export function describeKey(key: string): { type: AssetType; name: string } {
	const colon = key.indexOf(":");
	const prefix = key.slice(0, colon);
	const rest = key.slice(colon + 1);
	if (prefix === "otel") return { type: "application", name: rest };
	if (prefix === "api_key") return { type: "api_key", name: rest.slice(rest.indexOf(":") + 1) };
	// SHIELD: app:bundle:<id>, app:path:<path>, app:runtime:<host>|<path>|<parent>.
	if (prefix === "app") {
		const id = rest.slice(rest.indexOf(":") + 1);
		if (rest.startsWith("path:")) return { type: "tool", name: id.split("/").pop() || id };
		if (rest.startsWith("runtime:")) return { type: "tool", name: (id.split("|")[1] || id).split("/").pop() || id };
		return { type: "tool", name: id };
	}
	return { type: PREFIX_TYPES[prefix] ?? "tool", name: rest };
}
