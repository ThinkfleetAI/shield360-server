import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import type { SiemCategory, SiemHealth } from "@/lib/platform/siem/types";

/** Calls a SIEM route; throws the server's message on failure. */
export async function siemApi<T>(url: string, init?: RequestInit): Promise<T> {
	const res = await fetch(url, { ...init, headers: getRequestHeaders({ "Content-Type": "application/json" }) });
	const body = await res.json().catch(() => ({}));
	if (!res.ok) {
		const data = (body as { data?: { error?: string } }).data;
		throw new Error((body as { err?: string }).err || data?.error || getMessage().SIEM_ACTION_FAILED);
	}
	return (body as { data: T }).data;
}

export function categoryLabel(category: SiemCategory, long = false): string {
	const m = getMessage();
	const labels: Record<SiemCategory, [string, string]> = {
		data_protection: [m.SIEM_CATEGORY_SHORT_DATA_PROTECTION, m.SIEM_CATEGORY_DATA_PROTECTION],
		audit: [m.SIEM_CATEGORY_SHORT_AUDIT, m.SIEM_CATEGORY_AUDIT],
		authentication: [m.SIEM_CATEGORY_SHORT_AUTHENTICATION, m.SIEM_CATEGORY_AUTHENTICATION],
		shadow_ai: [m.SIEM_CATEGORY_SHORT_SHADOW_AI, m.SIEM_CATEGORY_SHADOW_AI],
		agent_gateway: [m.SIEM_CATEGORY_SHORT_AGENT_GATEWAY, m.SIEM_CATEGORY_AGENT_GATEWAY],
		// SHIELD: activity provenance.
		agent_activity: [m.SIEM_CATEGORY_SHORT_AGENT_ACTIVITY, m.SIEM_CATEGORY_AGENT_ACTIVITY],
		// SHIELD: interaction records.
		ai_interaction: [m.SIEM_CATEGORY_SHORT_AI_INTERACTION, m.SIEM_CATEGORY_AI_INTERACTION],
		// SHIELD: NVIDIA OpenShell sandbox decisions.
		agent_sandbox: [m.SIEM_CATEGORY_SHORT_AGENT_SANDBOX, m.SIEM_CATEGORY_AGENT_SANDBOX],
	};
	return labels[category][long ? 1 : 0];
}

export function statusLabel(status: SiemHealth["status"]): string {
	const m = getMessage();
	return {
		paused: m.SIEM_STATUS_PAUSED,
		pending: m.SIEM_STATUS_PENDING,
		healthy: m.SIEM_STATUS_HEALTHY,
		lagging: m.SIEM_STATUS_LAGGING,
		failing: m.SIEM_STATUS_FAILING,
	}[status];
}

export function lagLabel(seconds: number | null): string {
	const m = getMessage();
	if (!seconds) return m.SIEM_LAG_NONE;
	if (seconds < 120) return m.SIEM_LAG_SECONDS(seconds);
	if (seconds < 7200) return m.SIEM_LAG_MINUTES(Math.round(seconds / 60));
	return m.SIEM_LAG_HOURS(Math.round(seconds / 3600));
}

/** The trust policy a customer adds to the role Shield360 assumes. */
export function trustPolicy(sourceRoleArn: string, externalId: string): string {
	return JSON.stringify(
		{
			Version: "2012-10-17",
			Statement: [
				{
					Effect: "Allow",
					Principal: { AWS: sourceRoleArn },
					Action: "sts:AssumeRole",
					Condition: { StringEquals: { "sts:ExternalId": externalId } },
				},
			],
		},
		null,
		2
	);
}
