import getMessage from "@/constants/messages";
import type { ExternalFirewallProvider, IssueCode, Severity } from "@/lib/platform/external-firewalls/model";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: external firewalls — the settings page's calls and labels.

export class FirewallApiError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly body: Record<string, unknown>
	) {
		super(message);
	}
}

/** Calls an external-firewall route; throws the server's sentence on failure, never a blank. */
export async function firewallApi<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
	if (!res.ok) throw new FirewallApiError(typeof body.err === "string" ? body.err : getMessage().EXTFW_ACTION_FAILED, res.status, body);
	return body as T;
}

export function providerLabel(p: ExternalFirewallProvider): string {
	const m = getMessage();
	return {
		cloudflare: m.EXTFW_PROVIDER_CLOUDFLARE,
		aws_waf: m.EXTFW_PROVIDER_AWS_WAF,
		aws_security_group: m.EXTFW_PROVIDER_AWS_SG,
		azure_front_door_waf: m.EXTFW_PROVIDER_AZURE_FD,
		azure_app_gateway_waf: m.EXTFW_PROVIDER_AZURE_APPGW,
		azure_nsg: m.EXTFW_PROVIDER_AZURE_NSG,
		gcp_cloud_armor: m.EXTFW_PROVIDER_GCP_ARMOR,
	}[p];
}

/** The plain sentence for an issue, and the one thing to do about it. */
export function issueText(code: IssueCode): { text: string; fix: string } {
	const m = getMessage();
	return m.EXTFW_ISSUES[code];
}

export const SEVERITY_TONE: Record<Severity, string> = {
	critical: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	high: "bg-orange-50 text-orange-800 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	medium: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	low: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	info: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
};

export const BADGE = "inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset";
export const LABEL = "font-medium text-stone-800 dark:text-stone-200";
export const HELP = "text-xs text-stone-500 dark:text-stone-400";
