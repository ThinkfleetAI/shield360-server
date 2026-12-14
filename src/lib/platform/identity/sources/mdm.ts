import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryDevice, IdentitySourceError, SyncResult, emptyDevice } from "../types";

// Apple device management — Jamf Pro and Kandji — and SentinelOne EDR: each
// Mac's (or PC's) owner, OS and state. Jamf and Kandji often manage the Macs
// that Intune does not.

const MAX_DEVICES = 50_000;

/** The instance's origin. Plain HTTP and private addresses are refused by the HTTP client unless allowed. */
function originFrom(url: string, what: string): string {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		throw new IdentitySourceError(`Set the ${what} URL.`);
	}
	return parsed.origin;
}

// ---------------------------------------------------------------- Jamf Pro

type JamfComputer = {
	id: string;
	general?: { name?: string; lastContactTime?: string; remoteManagement?: { managed?: boolean } };
	userAndLocation?: { username?: string; email?: string; realname?: string };
	hardware?: { serialNumber?: string; model?: string };
	operatingSystem?: { name?: string; version?: string };
};

/** Jamf Pro: an API client (Read Computers), client credentials. */
export async function syncJamf(instanceUrl: string, clientId: string, clientSecret: string, o: NetworkPolicy): Promise<SyncResult> {
	if (!clientId || !clientSecret) throw new IdentitySourceError("Set the Jamf API client id and secret.");
	const base = originFrom(instanceUrl, "Jamf Pro");
	const auth = await gatewayJson<{ access_token?: string }>(
		`${base}/api/oauth/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret }).toString(),
		},
		o
	).catch((error) => {
		throw new IdentitySourceError(`Jamf sign-in failed: ${(error as Error).message}`);
	});
	if (!auth.access_token) throw new IdentitySourceError("Jamf returned no access token.");
	const computers: JamfComputer[] = [];
	for (let page = 0; computers.length < MAX_DEVICES; page++) {
		const res = await gatewayJson<{ totalCount?: number; results?: JamfComputer[] }>(
			`${base}/api/v1/computers-inventory?section=GENERAL&section=USER_AND_LOCATION&section=HARDWARE&section=OPERATING_SYSTEM&page=${page}&page-size=200`,
			{ headers: { Authorization: `Bearer ${auth.access_token}`, Accept: "application/json" } },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading Jamf computers failed (needs Read Computers): ${(error as Error).message}`);
		});
		computers.push(...(res.results || []));
		if (!res.results?.length || computers.length >= (res.totalCount ?? 0)) break;
	}
	return {
		people: [],
		devices: computers
			.filter((c) => c.general?.name)
			.map((c) => ({
				...emptyDevice(c.id, c.general?.name || ""),
				serial: c.hardware?.serialNumber || "",
				os: c.operatingSystem?.name || "macOS",
				osVersion: c.operatingSystem?.version || "",
				primaryUser: c.userAndLocation?.email || c.userAndLocation?.username || "",
				lastSeen: c.general?.lastContactTime || null,
				compliance: c.general?.remoteManagement?.managed === false ? "unmanaged" : "managed",
			})),
	};
}

// ---------------------------------------------------------------- Kandji

type KandjiDevice = {
	device_id: string;
	device_name?: string;
	serial_number?: string;
	platform?: string;
	os_version?: string;
	last_check_in?: string;
	user?: { email?: string; name?: string } | string;
	blueprint_name?: string;
};

/** Kandji: an API token with device read access, for the tenant's API URL. */
export async function syncKandji(apiUrl: string, apiToken: string, o: NetworkPolicy): Promise<SyncResult> {
	if (!apiToken) throw new IdentitySourceError("Set the Kandji API token.");
	const base = originFrom(apiUrl, "Kandji API");
	const devices: KandjiDevice[] = [];
	for (let offset = 0; devices.length < MAX_DEVICES; offset += 300) {
		const page = await gatewayJson<KandjiDevice[]>(
			`${base}/api/v1/devices?limit=300&offset=${offset}`,
			{ headers: { Authorization: `Bearer ${apiToken}`, Accept: "application/json" } },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading Kandji devices failed: ${(error as Error).message}`);
		});
		devices.push(...page);
		if (page.length < 300) break;
	}
	return {
		people: [],
		devices: devices
			.filter((d) => d.device_name)
			.map((d) => ({
				...emptyDevice(d.device_id, d.device_name || ""),
				serial: d.serial_number || "",
				os: d.platform || "",
				osVersion: d.os_version || "",
				primaryUser: typeof d.user === "string" ? d.user : d.user?.email || "",
				lastSeen: d.last_check_in || null,
				compliance: d.blueprint_name ? `blueprint: ${d.blueprint_name}` : "",
			})),
	};
}

// ---------------------------------------------------------------- SentinelOne

type S1Agent = {
	id: string;
	computerName?: string;
	osName?: string;
	osRevision?: string;
	lastLoggedInUserName?: string;
	lastActiveDate?: string;
	networkStatus?: string;
	activeThreats?: number;
	infected?: boolean;
	serialNumber?: string;
};

/** SentinelOne: a console API token (Viewer role is enough). */
export async function syncSentinelOne(consoleUrl: string, apiToken: string, o: NetworkPolicy): Promise<SyncResult> {
	if (!apiToken) throw new IdentitySourceError("Set the SentinelOne API token.");
	const base = originFrom(consoleUrl, "SentinelOne console");
	const agents: S1Agent[] = [];
	let cursor = "";
	do {
		const page = await gatewayJson<{ data?: S1Agent[]; pagination?: { nextCursor?: string | null } }>(
			`${base}/web/api/v2.1/agents?limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
			{ headers: { Authorization: `ApiToken ${apiToken}`, Accept: "application/json" } },
			o
		).catch((error) => {
			throw new IdentitySourceError(`Reading SentinelOne agents failed: ${(error as Error).message}`);
		});
		agents.push(...(page.data || []));
		cursor = page.pagination?.nextCursor || "";
	} while (cursor && agents.length < MAX_DEVICES);
	const devices: DirectoryDevice[] = agents
		.filter((a) => a.computerName)
		.map((a) => ({
			...emptyDevice(a.id, a.computerName || ""),
			serial: a.serialNumber || "",
			os: a.osName || "",
			osVersion: a.osRevision || "",
			lastUser: a.lastLoggedInUserName || "",
			lastSeen: a.lastActiveDate || null,
			health: a.networkStatus || "",
			riskLevel: a.infected ? "high" : (a.activeThreats || 0) > 0 ? "medium" : "none",
			openAlerts: a.activeThreats || 0,
		}));
	return { people: [], devices };
}
