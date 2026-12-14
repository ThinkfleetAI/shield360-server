import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryDevice, IdentitySourceError, RiskLevel, SyncResult, emptyDevice } from "../types";
import { RAPID7_REGIONS } from "../constants";

// Rapid7 InsightVM (cloud Integration API v4): assets with their risk score
// and vulnerability counts, so a computer running AI tools shows how exposed
// it is. A user or organisation API key from the Insight platform.

export type Rapid7Options = { region?: string; apiBase?: string } & NetworkPolicy;

const MAX_ASSETS = 50_000;

type Asset = {
	id: string;
	host_name?: string;
	os_description?: string;
	os_type?: string;
	risk_score?: number;
	critical_vulnerabilities?: number;
	severe_vulnerabilities?: number;
	last_assessed_for_vulnerabilities?: string;
	last_scan_end?: string;
};

/** Rapid7's risk scores run into the tens of thousands; banded for a glance. */
export function rapid7Risk(score: number): RiskLevel {
	if (!score) return "none";
	if (score >= 20_000) return "critical";
	if (score >= 5_000) return "high";
	if (score >= 1_000) return "medium";
	return "low";
}

export async function syncRapid7(apiKey: string, o: Rapid7Options): Promise<SyncResult> {
	if (!apiKey) throw new IdentitySourceError("Set the Insight platform API key.");
	const region = RAPID7_REGIONS.find((r) => r === o.region) || "us";
	const base = (o.apiBase || `https://${region}.api.insight.rapid7.com/vm/v4/integration`).replace(/\/+$/, "");
	const assets: Asset[] = [];
	let cursor: string | undefined;
	for (let page = 0; assets.length < MAX_ASSETS; page++) {
		const query = new URLSearchParams({ size: "500", ...(cursor ? { cursor } : { page: String(page) }) });
		const res = await gatewayJson<{ data?: Asset[]; metadata?: { cursor?: string; totalPages?: number } }>(
			`${base}/assets?${query}`,
			{ method: "POST", headers: { "X-Api-Key": apiKey, "Content-Type": "application/json", Accept: "application/json" }, body: "{}" },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading InsightVM assets failed (check the region and key): ${(error as Error).message}`);
		});
		assets.push(...(res.data || []));
		const more = res.metadata?.cursor ? res.metadata.cursor !== cursor : page + 1 < (res.metadata?.totalPages ?? 0);
		if (!res.data?.length || !more) break;
		cursor = res.metadata?.cursor;
	}
	const devices: DirectoryDevice[] = assets
		.filter((a) => a.host_name)
		.map((a) => ({
			...emptyDevice(a.id, a.host_name || ""),
			os: a.os_type || a.os_description || "",
			osVersion: a.os_description || "",
			lastSeen: a.last_assessed_for_vulnerabilities || a.last_scan_end || null,
			riskScore: Number(a.risk_score) || 0,
			riskLevel: rapid7Risk(Number(a.risk_score) || 0),
			criticalVulns: Number(a.critical_vulnerabilities) || 0,
			severeVulns: Number(a.severe_vulnerabilities) || 0,
		}));
	return { people: [], devices };
}
