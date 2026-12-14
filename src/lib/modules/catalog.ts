// SHIELD: product modules — what Shield360 sells as separate products on one
// platform.
//
//   developer    the engineering workforce on its endpoints: coding agents,
//                AI-code provenance, the OpenTelemetry collector fleet, the
//                Kubernetes controller, the MCP gateway for developers
//   observability
//                the AI in the organisation's own product, reported through
//                the SDK or OpenTelemetry: telemetry, requests and
//                exceptions, dashboards, prompts, OpenGround, evaluations,
//                agent tests, context and memory, vault
//   finance      costs and spend, budgets, subscriptions and seats, vendor
//                keys and reconciliation, the Finance and Executive views
//   compliance   framework controls, evidence, findings, audits and reviews,
//                impact assessments, AI intake, risk register, legal holds,
//                data retention
//   security     visibility, data protection, prompt injection, enforcement,
//                agent access, AI account identity, the analyst and
//                detections, SIEM, sensitive-data scans
//
// Everything else is the platform ("core"): organisations, projects, members,
// roles, SSO, settings, the connectors framework, the audit log, Home, the
// alerting infrastructure and the AI inventory. Core is always included.
//
// Pure and client-safe: the sidebar, the page gate and the server all read
// this file. Which routes belong to which module is in ./routes.ts; who holds
// which module is ./entitlements.ts (server only).

export const MODULE_IDS = ["developer", "observability", "finance", "compliance", "security"] as const;

export type ModuleId = (typeof MODULE_IDS)[number];

/** A module, or the platform every organisation has. */
export type ModuleOrCore = ModuleId | "core";

export const isModuleId = (value: unknown): value is ModuleId =>
	typeof value === "string" && (MODULE_IDS as readonly string[]).includes(value);

/**
 * What a check does when it cannot know which modules an organisation holds
 * (its records unreadable). Same rule as the plan catalogue's whenUnknown
 * (lib/base316/plans.ts): access to a module's screens fails open, so an
 * outage never locks a paying customer out of what they bought; the few
 * routes that reveal raw sensitive values fail closed (routes.ts,
 * FAIL_CLOSED_API_ROUTES), so an outage never shows what a plan would hide.
 */
export type ModuleWhenUnknown = "allow" | "deny";

export type ModuleDefinition = {
	id: ModuleId;
	whenUnknown: ModuleWhenUnknown;
};

export const MODULES: Readonly<Record<ModuleId, ModuleDefinition>> = Object.freeze({
	developer: { id: "developer", whenUnknown: "allow" },
	observability: { id: "observability", whenUnknown: "allow" },
	finance: { id: "finance", whenUnknown: "allow" },
	compliance: { id: "compliance", whenUnknown: "allow" },
	security: { id: "security", whenUnknown: "allow" },
});

/**
 * Modules that holding another one brings with it. Developer was split in
 * two (2026-10): its app side became Observability. Every grant, plan,
 * subscription, licence and bundle sold as Developer before the split
 * included those pages, so holding Developer still means holding
 * Observability, wherever the modules are read (entitlements.ts,
 * lib/base316/plans.ts modulesForSubscription, lib/licensing/modules.ts).
 * Applied at read time: no stored grant or licence changes. The reverse never
 * holds: Observability alone opens none of Developer's pages.
 */
export const MODULE_IMPLIES: Readonly<Partial<Record<ModuleId, readonly ModuleId[]>>> = Object.freeze({
	developer: Object.freeze(["observability"] as ModuleId[]),
});

/** The modules that holding `module` brings with it (MODULE_IMPLIES), not the module itself. */
export const impliedBy = (module: ModuleId): readonly ModuleId[] => MODULE_IMPLIES[module] || [];

/**
 * The modules held, with everything they imply (MODULE_IMPLIES), in
 * catalogue order, without duplicates or anything unknown.
 */
export function withImpliedModules(modules: Iterable<string>): ModuleId[] {
	const found = new Set<string>();
	for (const held of Array.from(modules)) {
		if (!isModuleId(held)) continue;
		found.add(held);
		impliedBy(held).forEach((implied) => found.add(implied));
	}
	return MODULE_IDS.filter((m) => found.has(m));
}

/**
 * Bundles: names a licence, a Base316 SKU or an administrator may use for a
 * set of modules. `all` is an alias of `complete`.
 */
export const MODULE_BUNDLES: Readonly<Record<string, readonly ModuleId[]>> = Object.freeze({
	governance: Object.freeze(["compliance", "security"] as ModuleId[]),
	complete: MODULE_IDS,
	all: MODULE_IDS,
});

/**
 * Module ids and bundle names, comma- or space-separated or as an array, to
 * the modules they stand for (deduplicated, in catalogue order). Null when
 * any entry is neither a module nor a bundle.
 */
export function parseModuleList(value: unknown): ModuleId[] | null {
	const entries = Array.isArray(value)
		? value
		: typeof value === "string"
			? value.split(/[\s,]+/)
			: null;
	if (!entries) return null;
	const found = new Set<ModuleId>();
	for (const raw of entries) {
		if (typeof raw !== "string") return null;
		const entry = raw.trim().toLowerCase();
		if (!entry) continue;
		if (isModuleId(entry)) found.add(entry);
		else if (Object.prototype.hasOwnProperty.call(MODULE_BUNDLES, entry)) MODULE_BUNDLES[entry].forEach((m) => found.add(m));
		else return null;
	}
	return MODULE_IDS.filter((m) => found.has(m));
}

/** Modules in catalogue order, without duplicates or anything unknown. */
export const orderedModules = (modules: Iterable<string>): ModuleId[] => {
	const set = new Set(Array.from(modules));
	return MODULE_IDS.filter((m) => set.has(m));
};

/** The modules an Auditor may ever see: evidence, and nothing else. */
export const AUDITOR_MODULES: readonly ModuleId[] = Object.freeze(["compliance"] as ModuleId[]);

/**
 * SHIELD: role views — the modules finance staff may reach: Finance, plus the
 * two its own screens read (the cost trend is Observability's /api/metrics,
 * model prices are /api/openground/models, AI code is Developer's). Their
 * role's permissions keep the rest of those two closed. Never Security or
 * Compliance.
 */
export const FINANCE_ROLE_MODULES: readonly ModuleId[] = Object.freeze(["developer", "observability", "finance"] as ModuleId[]);

/** The response code a route answers with when the person's role does not reach the module. */
export const ROLE_MODULE_REFUSED_CODE = "role_module_refused";

/** The response code a route answers with when the organisation lacks the module. */
export const MODULE_REQUIRED_CODE = "module_required";
