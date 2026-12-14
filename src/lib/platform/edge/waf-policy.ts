import { createHash } from "crypto";
import { aiAppForEdge } from "@/lib/platform/edge/ai-app-settings";
import type { EdgeWafRouteSettings, EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
// SHIELD: virtual patching — packs come from the effective catalog (bundled + CVE protection feed).
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
// SHIELD: per-route request limits.
import { limitsForEdge } from "@/lib/platform/edge/request-limits";

// SHIELD: the edgeWaf section of the platform policy Edge instances read
// (app/api/collector/device/policy, cli/internal/edge/platform_waf.go).
// Server only.

const routeForEdge = (r: EdgeWafRouteSettings) => {
	const o: Record<string, unknown> = {};
	if (r.enabled !== null) o.enabled = r.enabled;
	if (r.mode) o.mode = r.mode;
	if (r.paranoiaLevel) o.paranoiaLevel = r.paranoiaLevel;
	if (r.inboundThreshold) o.inboundThreshold = r.inboundThreshold;
	if (r.rateLimit) o.rateLimit = { requestsPerSecond: r.rateLimit.requestsPerSecond, burst: r.rateLimit.burst };
	const aiApp = aiAppForEdge(r.aiApp);
	if (aiApp) o.aiApp = aiApp;
	// SHIELD: AI attack agents (cli/internal/edge/agents.go PlatformAIAgents).
	const a = r.aiAgents;
	const behaviorBlock = a?.behaviorBlock ?? null;
	if (a && (a.tripwire !== null || a.deter !== null || a.retryAfterSeconds !== null || behaviorBlock !== null)) {
		o.aiAgents = {
			...(a.tripwire !== null ? { tripwire: a.tripwire } : {}),
			...(a.deter !== null ? { deter: a.deter } : {}),
			...(a.retryAfterSeconds !== null ? { retryAfterSeconds: a.retryAfterSeconds } : {}),
			...(behaviorBlock !== null ? { behaviorBlock } : {}),
		};
	}
	// SHIELD: visitor identity (cli/internal/edge/identity.go PlatformWAFRoute.SecurityCookie).
	if (typeof r.securityCookie === "boolean") o.securityCookie = r.securityCookie;
	// SHIELD: per-route exemptions (cli/internal/edge/route_exemptions.go PlatformExemptions).
	const ex = r.exemptions;
	if (ex) {
		const set = Object.fromEntries(Object.entries(ex).filter(([, m]) => m !== null));
		if (Object.keys(set).length) o.exemptions = set;
	}
	// SHIELD: trusted device keys (cli/internal/edge/devices.go PlatformWAFRoute.Devices).
	if (r.devices) o.devices = r.devices;
	if (r.devices === "required" && r.devicePaths?.length) o.devicePaths = r.devicePaths;
	return o;
};

// SHIELD: blocking controls, in Edge's units (cli/internal/edge/platform_protect.go).
const deceptionForEdge = (s: EdgeWafSettings) => {
	const d = s.deception;
	if (!d) return undefined;
	if (!d.action && !d.ttlMinutes && !d.paths.length) return undefined;
	return { ...(d.action ? { action: d.action } : {}), ...(d.ttlMinutes ? { ttlSeconds: d.ttlMinutes * 60 } : {}), paths: d.paths };
};

const reputationForEdge = (s: EdgeWafSettings) =>
	s.reputation
		? { threshold: s.reputation.threshold, windowSeconds: s.reputation.windowMinutes * 60, ttlSeconds: s.reputation.banMinutes * 60, action: s.reputation.action }
		: undefined;

// SHIELD: crawler verification and browser check paths (cli/internal/edge/platform_protect.go PlatformBots).
const botsForEdge = (s: EdgeWafSettings) => {
	const b = s.bots;
	if (!b) return undefined;
	const paths = Object.entries(b.challengePaths ?? {}).filter(([, list]) => list.length);
	if (b.verify === null && !b.fakeAction && !paths.length) return undefined;
	return {
		...(b.verify !== null ? { verify: b.verify } : {}),
		...(b.fakeAction ? { fakeAction: b.fakeAction } : {}),
		...(paths.length ? { challengePaths: Object.fromEntries(paths) } : {}),
	};
};

// SHIELD: country and network owner rules (cli/internal/edge/platform_protect.go PlatformGeo).
const geoForEdge = (s: EdgeWafSettings) => {
	const g = s.geo;
	if (!g || (!g.source && g.rules === null)) return undefined;
	return {
		...(g.source ? { source: g.source } : {}),
		...(g.source === "maxmind" && g.maxmindAccountId ? { maxmindAccountId: g.maxmindAccountId } : {}),
		...(g.rules !== null
			? {
					rules: g.rules.map((r) => ({
						action: r.action,
						...(r.countries.length ? { countries: r.countries } : {}),
						...(r.asns.length ? { asns: r.asns } : {}),
						...(r.except ? { except: true } : {}),
						...(r.routes.length ? { routes: r.routes } : {}),
					})),
				}
			: {}),
	};
};

/** SHIELD: virtual patching — the heartbeat capability of an Edge that reads edgeWaf.packModes (cli/internal/edge/pack_modes.go). */
export const WAF_PACK_MODES_CAPABILITY = "waf.pack_modes";

/** SHIELD: virtual patching — what the instance reads. packModes: it reported WAF_PACK_MODES_CAPABILITY. */
export type EdgeWafPolicyOptions = { packModes?: boolean };

/**
 * The edgeWaf section of the platform policy, or undefined when nothing is
 * set (an instance then runs on its own file alone). The version is a hash
 * of the content, so Edge rebuilds only when something changed.
 *
 * SHIELD: virtual patching — pack modes go only to an instance that reads
 * them (`packModes`). Any other instance would run a monitor pack as each
 * route's WAF mode says, blocking on routes that block, so a monitor pack is
 * left out for it instead.
 */
export function edgeWafPolicy(s: EdgeWafSettings, opts: EdgeWafPolicyOptions = {}): Record<string, unknown> | undefined {
	const routes: Record<string, Record<string, unknown>> = {};
	const defaults = routeForEdge(s.defaults);
	if (Object.keys(defaults).length) routes["*"] = defaults;
	for (const [name, r] of Object.entries(s.routes)) {
		const o = routeForEdge(r);
		if (Object.keys(o).length) routes[name] = o;
	}
	const exclusions = s.exclusions.map((e) => ({
		route: e.route,
		rules: e.rules,
		...(e.pathPrefix ? { pathPrefix: e.pathPrefix } : {}),
		...(e.methods?.length ? { methods: e.methods } : {}),
		...(e.targets?.length ? { targets: e.targets } : {}),
	}));
	const rulePacks = getEdgeRulePacks().filter((p) => s.rulePacks.includes(p.id)).map((p) => ({ id: p.id, rules: p.rules }));
	// SHIELD: virtual patching — the environment's own approved packs, while on.
	for (const p of s.envPacks ?? []) if (s.rulePacks.includes(p.id) && !rulePacks.some((x) => x.id === p.id)) rulePacks.push({ id: p.id, rules: p.rules });
	// SHIELD: virtual patching — pack modes for the packs sent, or monitor packs left out.
	const modes = s.packModes ?? {};
	const packModes: Record<string, "monitor" | "block"> = {};
	for (const p of rulePacks) if (modes[p.id] === "monitor" || modes[p.id] === "block") packModes[p.id] = modes[p.id];
	if (!opts.packModes) {
		for (let i = rulePacks.length - 1; i >= 0; i--) if (packModes[rulePacks[i].id] === "monitor") rulePacks.splice(i, 1);
	}
	const sendModes = opts.packModes && Object.keys(packModes).length > 0;
	// SHIELD: response rules — clients that must pass the browser check (response-rules/policy.ts).
	const challenge = (s.access as { challenge?: string[] }).challenge ?? [];
	const access = { allow: s.access.allow, deny: s.access.deny, ...(challenge.length ? { challenge } : {}) };
	const deception = deceptionForEdge(s);
	const reputation = reputationForEdge(s);
	const feeds = (s.feeds ?? []).map((f) => ({ name: f.name, url: f.url, action: f.action, refreshSeconds: f.refreshHours * 3600 }));
	const bots = botsForEdge(s);
	const geo = geoForEdge(s);
	// SHIELD: per-route request limits (cli/internal/edge/request_limits.go PlatformWAF.Limits); an Edge that predates them ignores the section.
	const limits = limitsForEdge(s.limits);
	if (
		!Object.keys(routes).length &&
		!exclusions.length &&
		!rulePacks.length &&
		!access.allow.length &&
		!access.deny.length &&
		!challenge.length &&
		!deception &&
		!reputation &&
		!feeds.length &&
		!bots &&
		!geo &&
		!limits
	) {
		return undefined;
	}
	const content = {
		routes,
		exclusions,
		rulePacks,
		...(sendModes ? { packModes } : {}),
		access,
		...(deception ? { deception } : {}),
		...(reputation ? { reputation } : {}),
		...(feeds.length ? { feeds } : {}),
		...(bots ? { bots } : {}),
		...(geo ? { geo } : {}),
		...(limits ? { limits } : {}),
	};
	const version = createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
	return { version, ...content };
}
