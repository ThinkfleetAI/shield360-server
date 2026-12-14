import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: open-core agents — the licensed features of the commercial agents
// (CLI, collector, AI proxy, Edge), each granted by one product module.
// Feature-agnostic keys, never permission literals. The commercial agents'
// copy is cli/ee/entitle/features.json; agent-features.test.ts fails when the
// two differ.

export const AGENT_FEATURES: Readonly<Record<string, ModuleId>> = Object.freeze({
	"agent.sequence": "security",
	"agent.canary": "security",
	"agent.accounts": "security",
	"agent.authz": "security",
	"agent.injection_packs": "security",
	"edge.ai_app": "security",
	"edge.reputation": "security",
	"edge.decoys": "security",
	"edge.decisions": "security",
	"edge.flagged": "security",
	"edge.agent_keys": "security",
	"edge.auth_proxy": "security",
	"collector.openshell_sync": "security",
	"collector.span_alerts": "observability",
});

/** The licensed agent features the modules held grant, sorted. */
export function agentFeaturesFor(modules: readonly ModuleId[]): string[] {
	const held = new Set(modules);
	return Object.keys(AGENT_FEATURES)
		.filter((feature) => held.has(AGENT_FEATURES[feature]))
		.sort();
}

/** Modules in catalogue order, without duplicates or anything unknown. */
export const catalogueOrder = (modules: Iterable<string>): ModuleId[] => {
	const set = new Set(Array.from(modules));
	return MODULE_IDS.filter((m) => set.has(m));
};
