import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryDevice, IdentitySourceError, SyncResult, emptyDevice } from "../types";

// CrowdStrike Falcon: every host the sensor is on, who last signed in to it,
// and its open alerts. An API client with the Hosts: Read and Alerts: Read
// scopes, in the customer's own Falcon cloud.

export const FALCON_CLOUDS: Record<string, string> = {
	"us-1": "https://api.crowdstrike.com",
	"us-2": "https://api.us-2.crowdstrike.com",
	"eu-1": "https://api.eu-1.crowdstrike.com",
	"us-gov-1": "https://api.laggar.gcw.crowdstrike.com",
};

export type FalconCredentials = { clientId: string; clientSecret: string };
export type FalconOptions = { cloud?: string; apiBase?: string } & NetworkPolicy;

const MAX_HOSTS = 50_000;
const PAGE = 5000;
const ENTITY_BATCH = 100;

type FalconHost = {
	device_id: string;
	hostname?: string;
	platform_name?: string;
	os_version?: string;
	last_seen?: string;
	last_login_user?: string;
	status?: string;
	serial_number?: string;
};

export async function syncFalcon(c: FalconCredentials, o: FalconOptions): Promise<SyncResult> {
	if (!c.clientId || !c.clientSecret) throw new IdentitySourceError("Set the API client id and secret.");
	const base = (o.apiBase || FALCON_CLOUDS[o.cloud || "us-1"] || FALCON_CLOUDS["us-1"]).replace(/\/+$/, "");
	const auth = await gatewayJson<{ access_token?: string }>(
		`${base}/oauth2/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret }).toString(),
		},
		o
	).catch((error) => {
		throw new IdentitySourceError(`Falcon sign-in failed (check the cloud and the API client): ${(error as Error).message}`);
	});
	if (!auth.access_token) throw new IdentitySourceError("Falcon returned no access token.");
	const headers = { Authorization: `Bearer ${auth.access_token}`, "Content-Type": "application/json" };

	const ids: string[] = [];
	for (let offset = 0; offset < MAX_HOSTS; offset += PAGE) {
		const page = await gatewayJson<{ resources?: string[]; meta?: { pagination?: { total?: number } } }>(
			`${base}/devices/queries/devices/v1?limit=${PAGE}&offset=${offset}`,
			{ headers },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Listing Falcon hosts failed (needs Hosts: Read): ${(error as Error).message}`);
		});
		ids.push(...(page.resources || []));
		if (!page.resources?.length || ids.length >= (page.meta?.pagination?.total ?? 0)) break;
	}

	const hosts: FalconHost[] = [];
	for (let i = 0; i < ids.length; i += ENTITY_BATCH) {
		const batch = await gatewayJson<{ resources?: FalconHost[] }>(
			`${base}/devices/entities/devices/v2`,
			{ method: "POST", headers, body: JSON.stringify({ ids: ids.slice(i, i + ENTITY_BATCH) }) },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading Falcon host details failed (needs Hosts: Read): ${(error as Error).message}`);
		});
		hosts.push(...(batch.resources || []));
	}

	// Open alerts per host; without Alerts: Read the counts stay at zero.
	const openAlerts = new Map<string, number>();
	const alertIds = await gatewayJson<{ resources?: string[] }>(
		`${base}/alerts/queries/alerts/v2?limit=1000&filter=${encodeURIComponent("status:!'closed'")}`,
		{ headers },
		o
	).catch(() => ({ resources: [] as string[] }));
	for (let i = 0; i < (alertIds.resources || []).length; i += ENTITY_BATCH) {
		const alerts = await gatewayJson<{ resources?: { device?: { device_id?: string } }[] }>(
			`${base}/alerts/entities/alerts/v2`,
			{ method: "POST", headers, body: JSON.stringify({ composite_ids: alertIds.resources!.slice(i, i + ENTITY_BATCH) }) },
			o
		).catch(() => ({ resources: [] }));
		for (const alert of alerts.resources || []) {
			const id = alert.device?.device_id;
			if (id) openAlerts.set(id, (openAlerts.get(id) || 0) + 1);
		}
	}

	const devices: DirectoryDevice[] = hosts
		.filter((h) => h.hostname)
		.map((h) => ({
			...emptyDevice(h.device_id, h.hostname || ""),
			serial: h.serial_number || "",
			os: h.platform_name || "",
			osVersion: h.os_version || "",
			lastUser: h.last_login_user || "",
			lastSeen: h.last_seen || null,
			health: h.status || "",
			openAlerts: openAlerts.get(h.device_id) || 0,
		}));
	return { people: [], devices };
}
