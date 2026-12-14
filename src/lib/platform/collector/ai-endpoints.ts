import getMessage from "@/constants/messages";
import { SHARED_FRONT_END_HOSTS } from "@/lib/platform/collector/ai-catalog";
import { SHARED_SUFFIXES } from "@/lib/platform/analyst/classify/catalogue";

// SHIELD: the organisation's own cloud AI endpoints — Azure OpenAI and AI
// Foundry resources, Bedrock runtime endpoints, regional Vertex hosts, an
// internal model gateway. They answer on per-resource and per-region names no
// built-in list can hold, and nothing else the platform stores names them
// (the Azure OpenAI and Bedrock spend connectors hold subscription ids and
// billing credentials, not runtime hosts). Collectors match them like model
// APIs (device-catalog.ts). Pure: safe to import from client code.

export type AiEndpoint = { host: string; provider: string };

/** More than this is not a list anyone keeps by hand. */
export const MAX_AI_ENDPOINTS = 50;

const LABEL = "[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?";
const HOSTNAME = new RegExp(`^${LABEL}(\\.${LABEL})+$`);
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]+$/;

/** The provider an endpoint is, from its name: what the collector reports it as. */
export function endpointProvider(host: string): string {
	if (/\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/.test(host)) return "azure-openai";
	if (/^bedrock(-runtime|-agent-runtime)?(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/.test(host)) return "bedrock";
	if (/^[a-z0-9-]+-aiplatform\.googleapis\.com$/.test(host)) return "google";
	return "custom";
}

/**
 * One endpoint as typed: a host, or a URL pasted from a portal. The scheme,
 * path and port are dropped; what is left must be a DNS name or an address.
 * Returns "" when it is neither.
 */
export function normaliseEndpointHost(raw: string): string {
	let host = String(raw || "").trim().toLowerCase();
	host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
	host = host.split(/[/?#]/)[0] || "";
	if (host.includes("@")) return "";
	// [v6]:port, then name:port.
	const bracketed = /^\[([0-9a-f:]+)\](:\d+)?$/.exec(host);
	if (bracketed) host = bracketed[1];
	else if ((host.match(/:/g) || []).length === 1) host = host.replace(/:\d+$/, "");
	host = host.replace(/\.$/, "");
	if (!host || host.length > 253) return "";
	if (IPV4.test(host)) return host;
	if (host.includes(":")) return IPV6.test(host) && host.split(":").length >= 3 ? host : "";
	return HOSTNAME.test(host) ? host : "";
}

/** A host whose addresses carry ordinary traffic: matching it would count that traffic as AI. */
function isShared(host: string): boolean {
	return SHARED_FRONT_END_HOSTS.includes(host) || SHARED_SUFFIXES.includes(host);
}

/**
 * Validates an update: `{ hosts: string[] }`. Returns the endpoints, or the
 * message to show. Duplicates collapse; an invalid or shared host fails the
 * whole update so nothing is saved that the person did not mean.
 */
export function parseAiEndpoints(input: unknown): [string | null, AiEndpoint[] | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.COLLECTOR_AI_ENDPOINTS_INVALID, null];
	const body = input as Record<string, unknown>;
	if (Object.keys(body).some((k) => k !== "hosts")) return [m.COLLECTOR_AI_ENDPOINTS_INVALID, null];
	if (!Array.isArray(body.hosts)) return [m.COLLECTOR_AI_ENDPOINTS_INVALID, null];
	if (body.hosts.length > MAX_AI_ENDPOINTS) return [m.COLLECTOR_AI_ENDPOINTS_TOO_MANY, null];
	const out: AiEndpoint[] = [];
	const seen = new Set<string>();
	for (const raw of body.hosts) {
		if (typeof raw !== "string") return [m.COLLECTOR_AI_ENDPOINTS_INVALID, null];
		if (!raw.trim()) continue;
		if (raw.includes("*")) return [`${m.COLLECTOR_AI_ENDPOINTS_INVALID_HOST} ${raw.trim().slice(0, 80)}`, null];
		const host = normaliseEndpointHost(raw);
		if (!host) return [`${m.COLLECTOR_AI_ENDPOINTS_INVALID_HOST} ${raw.trim().slice(0, 80)}`, null];
		if (isShared(host)) return [`${m.COLLECTOR_AI_ENDPOINTS_SHARED_HOST} ${host}`, null];
		if (seen.has(host)) continue;
		seen.add(host);
		out.push({ host, provider: endpointProvider(host) });
	}
	return [null, out];
}

/** A stored list, re-validated: anything that no longer passes is dropped rather than sent to machines. */
export function aiEndpointsFromStored(raw: string | null | undefined): AiEndpoint[] {
	let value: unknown = [];
	try {
		value = JSON.parse(raw || "[]");
	} catch {
		return [];
	}
	if (!Array.isArray(value)) return [];
	const out: AiEndpoint[] = [];
	const seen = new Set<string>();
	for (const entry of value.slice(0, MAX_AI_ENDPOINTS)) {
		const host = normaliseEndpointHost(typeof entry === "string" ? entry : String((entry as { host?: unknown })?.host ?? ""));
		if (!host || isShared(host) || seen.has(host)) continue;
		seen.add(host);
		out.push({ host, provider: endpointProvider(host) });
	}
	return out;
}
