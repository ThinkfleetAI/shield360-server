import { AI_APPS, AI_PROVIDER_HOSTS, AI_WEB_SERVICES, SHARED_FRONT_END_HOSTS, catalogAppClass, isBuiltInAiAppName } from "@/lib/platform/collector/ai-catalog";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";

// What the platform already knows, for the unknown-AI classification: the AI
// catalogue's domains, apps and MCP servers (anything here is not unknown), and
// shared front-end infrastructure (anything here is never suggested at all).
//
// The domains mirror what the browser extension (AI_WEB_HOSTS), the collector's
// site list (cli/internal/collector/activity/sites.go) and its network
// providers (cli/internal/collector/netobserve/providers.go) match. The shared
// hosts mirror cli/internal/collector/sharedhosts: an address those resolve to
// carries ordinary traffic, and naming one as an AI service would be wrong.

/** AI services and APIs the collector, the extension or the network observer already match. */
// SHIELD: derived from the AI catalog (ai-catalog.ts), plus older names
// sites.go once matched, so nothing that was known becomes unknown.
export const KNOWN_AI_DOMAINS: ReadonlySet<string> = new Set([
	...Object.values(AI_WEB_HOSTS).flat(),
	...AI_WEB_SERVICES.flatMap((service) => service.domains),
	...AI_PROVIDER_HOSTS.map((entry) => entry.host),
	"api.claude.ai",
	"copilot.github.com",
]);

/** cli/internal/collector/sharedhosts: hosts on front ends shared with AI services that carry ordinary traffic. */
export const SHARED_HOSTS: ReadonlySet<string> = new Set(SHARED_FRONT_END_HOSTS);

/**
 * Registrable domains that front many unrelated sites and services — CDNs,
 * cloud front ends, the big platforms' shared asset hosts. A host under one
 * of these says nothing about what the service is, so it is never suggested.
 */
export const SHARED_SUFFIXES: readonly string[] = [
	"google.com",
	"googleapis.com",
	"gstatic.com",
	"googleusercontent.com",
	"googlevideo.com",
	"youtube.com",
	"microsoft.com",
	"microsoftonline.com",
	"live.com",
	"office.com",
	"office.net",
	"windows.net",
	"azureedge.net",
	"azurefd.net",
	"bing.com",
	"cloudfront.net",
	"amazonaws.com",
	"akamaihd.net",
	"akamaized.net",
	"edgekey.net",
	"edgesuite.net",
	"fastly.net",
	"fastlylb.net",
	"cloudflare.com",
	"cloudflare.net",
	"workers.dev",
	"pages.dev",
	"vercel.app",
	"netlify.app",
	"herokuapp.com",
	"github.io",
	"githubusercontent.com",
	"apple.com",
	"icloud.com",
];

/** MCP servers common enough that a new sighting of one is not news. */
export const KNOWN_MCP_SERVERS: ReadonlySet<string> = new Set([
	"filesystem",
	"github",
	"gitlab",
	"git",
	"fetch",
	"memory",
	"sequential-thinking",
	"sequentialthinking",
	"playwright",
	"puppeteer",
	"context7",
	"slack",
	"linear",
	"notion",
	"sentry",
	"postgres",
	"sqlite",
	"brave-search",
	"time",
	"everything",
	"ide",
	"shield360",
]);

/** A domain as the catalogue keys it: lower case, no scheme, port, path or leading www. */
export function normaliseDomain(raw: string): string {
	let host = (raw || "").trim().toLowerCase();
	host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
	host = host.split(/[/?#]/)[0].split("@").pop() || "";
	host = host.replace(/:\d+$/, "").replace(/\.$/, "");
	return host.startsWith("www.") ? host.slice(4) : host;
}

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOCAL_SUFFIXES = [".local", ".internal", ".lan", ".corp", ".home", ".localhost", ".test", ".invalid", ".arpa"];

/** Whether a host is a name worth classifying: a public domain with a dot, not an address or a local name. */
export function isClassifiableDomain(domain: string): boolean {
	if (!domain || domain.length > 253 || !domain.includes(".")) return false;
	if (IPV4.test(domain) || domain.includes(":") || domain === "localhost") return false;
	if (LOCAL_SUFFIXES.some((s) => domain.endsWith(s))) return false;
	return /^[a-z0-9.-]+$/.test(domain);
}

const underSuffix = (domain: string, suffix: string) => domain === suffix || domain.endsWith(`.${suffix}`);

/** Shared front-end infrastructure: never suggested, whatever it looks like. */
export function isSharedInfrastructure(domain: string): boolean {
	const d = normaliseDomain(domain);
	return SHARED_HOSTS.has(d) || SHARED_HOSTS.has(`www.${d}`) || SHARED_SUFFIXES.some((s) => underSuffix(d, s));
}

/** Shield360's own domain: the app, the hosted proxy, the marketing site. */
export const PLATFORM_DOMAIN_SUFFIXES = ["shield360.ai"] as const;

/** Where this deployment says it lives: its own addresses, never an unknown AI service. */
export const PLATFORM_URL_ENV = [
	"SHIELD360_PUBLIC_URL",
	"NEXTAUTH_URL",
	"APP_URL",
	"NEXT_PUBLIC_APP_URL",
	"SHIELD360_HOSTED_PROXY_URL",
	"OTEL_EXPORTER_OTLP_ENDPOINT",
] as const;

/**
 * The platform's own hosts: Shield360's domain, the addresses this deployment
 * is configured with, and any the caller adds (an environment's own endpoints).
 * A value without a dot (localhost, a cluster service name) names no website.
 */
export function platformHosts(env: Record<string, string | undefined> = process.env, extra: (string | null | undefined)[] = []): string[] {
	const hosts = new Set<string>(PLATFORM_DOMAIN_SUFFIXES);
	for (const raw of [...PLATFORM_URL_ENV.map((key) => env[key]), ...extra]) {
		const host = normaliseDomain(raw || "");
		if (host.includes(".") && isClassifiableDomain(host)) hosts.add(host);
	}
	return Array.from(hosts);
}

/** One of the platform's own hosts, or a host under one. */
export function isPlatformHost(domain: string, hosts: readonly string[] = platformHosts()): boolean {
	const d = normaliseDomain(domain);
	return hosts.some((host) => underSuffix(d, host));
}

/** Already in the AI catalogue: the domain or a parent of it is matched today. */
export function isKnownAiDomain(domain: string): boolean {
	const d = normaliseDomain(domain);
	return Array.from(KNOWN_AI_DOMAINS).some((known) => underSuffix(d, known));
}

// SHIELD: an application with AI built in is known too: it is catalogued, not unknown AI.
export const isKnownAiApp = (name: string) => Object.prototype.hasOwnProperty.call(AI_APPS, name) || isBuiltInAiAppName(name);

/** SHIELD: an installed application the AI catalogue names, by identifier (bundle ID, executable). */
export const isKnownInstalledApp = (identifier: string) => catalogAppClass({ identifier }) !== null;

export const normaliseMcpServer = (name: string) => (name || "").trim().toLowerCase();

export const isKnownMcpServer = (name: string) => KNOWN_MCP_SERVERS.has(normaliseMcpServer(name));
