import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryDevice, IdentitySourceError, SyncResult, emptyDevice } from "../types";
import { DATADOG_SITES } from "../constants";

// Datadog: the hosts its Agent reports, with their OS and the integrations
// running on them. Mostly servers — useful for knowing what an AI workload
// runs on; laptops rarely carry the Datadog Agent. API key plus an
// application key with the hosts_read scope.

export type DatadogCredentials = { apiKey: string; appKey: string };
export type DatadogOptions = { site?: string; apiBase?: string } & NetworkPolicy;

const MAX_HOSTS = 50_000;
const PAGE = 1000;

type DatadogHost = {
	id?: number;
	name?: string;
	host_name?: string;
	apps?: string[];
	up?: boolean;
	last_reported_time?: number;
	meta?: { platform?: string; processor?: string; gohai?: string };
};

export async function syncDatadog(c: DatadogCredentials, o: DatadogOptions): Promise<SyncResult> {
	if (!c.apiKey || !c.appKey) throw new IdentitySourceError("Set both the API key and the application key.");
	const site = DATADOG_SITES.find((s) => s === o.site) || "datadoghq.com";
	const base = (o.apiBase || `https://api.${site}`).replace(/\/+$/, "");
	const hosts: DatadogHost[] = [];
	for (let start = 0; start < MAX_HOSTS; start += PAGE) {
		const page = await gatewayJson<{ host_list?: DatadogHost[]; total_matching?: number }>(
			`${base}/api/v1/hosts?count=${PAGE}&start=${start}&include_hosts_metadata=true`,
			{ headers: { "DD-API-KEY": c.apiKey, "DD-APPLICATION-KEY": c.appKey, Accept: "application/json" } },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading Datadog hosts failed (check the site and keys): ${(error as Error).message}`);
		});
		hosts.push(...(page.host_list || []));
		if (!page.host_list?.length || hosts.length >= (page.total_matching ?? 0)) break;
	}
	const devices: DirectoryDevice[] = hosts
		.filter((h) => h.host_name || h.name)
		.map((h) => ({
			...emptyDevice(String(h.id ?? h.host_name ?? h.name), h.host_name || h.name || ""),
			os: h.meta?.platform || "",
			lastSeen: h.last_reported_time ? new Date(h.last_reported_time * 1000).toISOString() : null,
			health: h.up === false ? "down" : h.up ? "up" : "",
			apps: (h.apps || []).slice(0, 50),
		}));
	return { people: [], devices };
}
