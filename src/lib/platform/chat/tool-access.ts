// SHIELD: security — Rex's tools answer to the caller's role.
//
// Rex (lib/platform/chat) is a model with tools. The chat route admits any
// member of the project, and the model chooses which tool to call from the
// conversation and from what earlier tools returned: span content, log lines,
// prompts, memories, all of which an outsider can write. So a tool that
// changes something, or reads a secret, must never be reachable just because
// the model asked for it. The invariant, tested in
// __tests__/lib/platform/chat/tool-access.test.ts:
//
//   - every Rex tool is listed here, either as read-only (project telemetry
//     and settings any member of the project can already see) or with the
//     permission its own API route requires;
//   - a gated tool is offered to the model only when the caller's role grants
//     that permission, resolved from the request before the model runs. A tool
//     the caller may not use does not exist for the model, so an injected
//     instruction cannot call it;
//   - with no grants resolved (another caller of getChatTools, a failure while
//     resolving), every gated tool is withheld: fail closed.
//
// Model output stays advisory: whatever Rex says, a change happens only
// through a tool the caller's own role could have used directly.

import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { PERMISSION_ALIASES, normalisePermission } from "@/lib/rbac/catalog";

/** Tools that change something or read a secret, and the permission each needs (its API route's). */
export const REX_TOOL_ACCESS: Readonly<Record<string, string>> = Object.freeze({
	create_rule: "rule_engine.configure",
	update_rule: "rule_engine.configure",
	delete_rule: "rule_engine.configure",
	link_entity_to_rule: "rule_engine.configure",
	unlink_entity_from_rule: "rule_engine.configure",
	create_alert: "alerts.manage",
	update_alert: "alerts.manage",
	delete_alert: "alerts.manage",
	test_alert: "alerts.manage",
	create_alert_destination: "alerts.manage",
	update_alert_destination: "alerts.manage",
	delete_alert_destination: "alerts.manage",
	test_alert_destination: "alerts.manage",
	list_alert_destinations: "alerts.read",
	get_alert_destination: "alerts.read",
	list_alerts: "alerts.read",
	get_alert: "alerts.read",
	create_context: "context.create",
	update_context: "context.update",
	delete_context: "context.delete",
	create_prompt: "prompt.create",
	update_prompt_version: "prompt.update",
	delete_prompt: "prompt.delete",
	create_vault_secret: "vault.write",
	update_vault_secret: "vault.write",
	delete_vault_secret: "vault.delete",
	list_vault_secrets: "vault.read",
	create_custom_model: "openground.configure",
	update_custom_model: "openground.configure",
	delete_custom_model: "openground.configure",
});

/**
 * Tools any member of the project may have Rex call: reads of the project's
 * own telemetry and settings.
 */
export const REX_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
	"list_rules",
	"get_rule",
	"list_rule_entities",
	"list_contexts",
	"get_prompt",
	"list_prompts",
	"list_memories",
	"search_memories",
	"get_scanner_findings",
	"list_custom_models",
	"get_telemetry_routing",
	"get_coding_session",
	"get_spend_report",
	"query_telemetry",
	"analyze_trace",
	"get_trace_analysis",
	"analyze_trace_batch",
	"analyze_traces_by_attribute",
]);

/**
 * Tools that change something and check the caller themselves on every call,
 * through the same extension point as their API routes (requireMemoryAccess).
 */
export const REX_SELF_CHECKED_TOOLS: ReadonlySet<string> = new Set(["add_memory", "update_memory", "delete_memory"]);

/** The permissions (from REX_TOOL_ACCESS) the caller holds. Empty on any failure. */
export type RexToolGrants = ReadonlySet<string>;

function granted(permissions: Iterable<string>, key: string): boolean {
	const list = Array.from(permissions);
	const wanted = PERMISSION_ALIASES[normalisePermission(key)] || [key];
	return wanted.every((k) => allows(list, k));
}

/** Resolves, from the request, which gated Rex tools the caller's role allows. Never throws. */
export async function resolveRexToolGrants(request?: Request): Promise<RexToolGrants> {
	try {
		const principal = await currentPrincipal(request);
		if (!principal?.organisationId) return new Set();
		const keys = Array.from(new Set(Object.values(REX_TOOL_ACCESS)));
		return new Set(keys.filter((key) => granted(principal.permissions, key)));
	} catch {
		return new Set();
	}
}

/**
 * The tools the model may see: read-only and self-checked tools, and gated
 * tools whose permission is granted. A tool on neither list is withheld (a new tool must
 * be classified before Rex can call it).
 */
export function gateRexTools<T extends Record<string, unknown>>(tools: T, grants: RexToolGrants | undefined): Partial<T> {
	const out: Partial<T> = {};
	for (const name of Object.keys(tools) as Array<keyof T & string>) {
		const need = REX_TOOL_ACCESS[name];
		if (need ? grants?.has(need) : REX_READ_ONLY_TOOLS.has(name) || REX_SELF_CHECKED_TOOLS.has(name)) out[name] = tools[name];
	}
	return out;
}
