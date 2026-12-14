import type { ModuleId } from "@/lib/modules/catalog";
import type { IssueSource } from "./types";

// SHIELD: Investigate an issue — what each tool reads and the permission the
// person asking must hold for it, the same one the page that shows that data
// checks. A tool the person may not use is not offered to the model, and each
// tool checks again when it runs, so a role never reads more through an
// investigation than it could open itself. Keys are the RBAC catalog's.
//
// A tool also needs one of its modules held by the organisation (the module
// whose pages show that data): no security events without Security, no
// spend without Finance. Alerts are core.

export type IssueToolName =
	| "list_apps"
	| "compare_app"
	| "get_slow_traces"
	| "search_logs"
	| "get_log_patterns"
	| "get_server_logs"
	| "search_cloudwatch_logs"
	| "get_cloud_metrics"
	| "get_recent_changes"
	| "get_behavior_findings"
	| "get_error_issues"
	| "get_kubernetes_events"
	| "get_security_events"
	| "get_related_alerts"
	| "get_spend_report";

const OBS: readonly ModuleId[] = ["observability"];
const LOGS: readonly ModuleId[] = ["observability", "security"];

export const ISSUE_TOOLS: Readonly<Record<IssueToolName, { permission: string; source: IssueSource; modules: readonly ModuleId[] | null }>> = Object.freeze({
	list_apps: { permission: "observability.read", source: "traces", modules: OBS },
	compare_app: { permission: "observability.read", source: "traces", modules: OBS },
	get_slow_traces: { permission: "traces.read", source: "traces", modules: OBS },
	search_logs: { permission: "logs.read", source: "logs", modules: LOGS },
	get_log_patterns: { permission: "logs.read", source: "logs", modules: LOGS },
	get_server_logs: { permission: "logs.read", source: "server_logs", modules: LOGS },
	search_cloudwatch_logs: { permission: "logs.read", source: "cloudwatch_logs", modules: LOGS },
	get_cloud_metrics: { permission: "observability.read", source: "metrics", modules: OBS },
	get_recent_changes: { permission: "observability.read", source: "changes", modules: OBS },
	get_behavior_findings: { permission: "observability.read", source: "metrics", modules: OBS },
	get_error_issues: { permission: "observability.read", source: "errors", modules: OBS },
	get_kubernetes_events: { permission: "observability.read", source: "kubernetes", modules: OBS },
	// The Edge and WAF event pages' own permission (api/app-security/runtime-events).
	get_security_events: { permission: "compliance.dataprotection.view", source: "security", modules: ["security"] },
	get_related_alerts: { permission: "alerts.read", source: "alerts", modules: null },
	get_spend_report: { permission: "costs.read", source: "cost", modules: ["finance"] },
});

export const ISSUE_TOOL_NAMES = Object.keys(ISSUE_TOOLS) as IssueToolName[];

/** The tools a person holding `allows`, in an organisation holding `holds`, may have run for them. */
export function allowedTools(allows: (key: string) => boolean, holds: (module: ModuleId) => boolean = () => true): IssueToolName[] {
	return ISSUE_TOOL_NAMES.filter((name) => {
		const tool = ISSUE_TOOLS[name];
		return allows(tool.permission) && (!tool.modules || tool.modules.some(holds));
	});
}

/** The permission keys behind a set of tools: what a reader of the thread must hold too. */
export function permissionsOf(tools: readonly IssueToolName[]): string[] {
	return [...new Set(tools.map((t) => ISSUE_TOOLS[t].permission))].sort();
}

/** Tool names stored on a thread, checked. */
export function toolsFromPermissions(permissions: readonly string[]): IssueToolName[] {
	const held = new Set(permissions);
	return ISSUE_TOOL_NAMES.filter((name) => held.has(ISSUE_TOOLS[name].permission));
}
