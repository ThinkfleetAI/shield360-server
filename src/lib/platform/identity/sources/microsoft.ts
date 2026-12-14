import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { DirectoryDevice, DirectoryPerson, IdentitySourceError, RiskLevel, SyncResult, emptyDevice, emptyPerson } from "../types";

// Microsoft: Entra ID (people), Intune (managed devices and their owners) and
// Defender for Endpoint (device risk, alerts, who signs in) — all through one
// app registration's client credentials. Application permissions needed:
//   Graph:     User.Read.All, DeviceManagementManagedDevices.Read.All (Intune)
//   Defender:  Machine.Read.All, Alert.Read.All (alerts), User.Read.All (logon users)

export type MicrosoftCredentials = { tenantId: string; clientId: string; clientSecret: string };
export type MicrosoftOptions = {
	graphBase?: string;
	authorityBase?: string;
	defenderBase?: string;
	includeIntune?: boolean;
} & NetworkPolicy;

const MAX_PEOPLE = 100_000;
const MAX_DEVICES = 50_000;
const LOGON_LOOKUPS = 500;

async function token(c: MicrosoftCredentials, scope: string, o: MicrosoftOptions): Promise<string> {
	if (!c.tenantId || !c.clientId || !c.clientSecret) throw new IdentitySourceError("Set the tenant id, client id and client secret.");
	const authority = (o.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	const res = await gatewayJson<{ access_token?: string }>(
		`${authority}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope }).toString(),
		},
		o
	).catch((error) => {
		throw new IdentitySourceError(`Microsoft sign-in failed: ${(error as Error).message}`);
	});
	if (!res.access_token) throw new IdentitySourceError("Microsoft returned no access token.");
	return res.access_token;
}

/** Every page of an OData collection, up to `max` items. */
async function all<T>(url: string, bearer: string, o: MicrosoftOptions, max: number): Promise<T[]> {
	const out: T[] = [];
	let next: string | undefined = url;
	while (next && out.length < max) {
		const page: { value?: T[]; "@odata.nextLink"?: string } = await gatewayJson(next, { headers: { Authorization: `Bearer ${bearer}` } }, o);
		out.push(...(page.value || []));
		next = page["@odata.nextLink"];
	}
	return out.slice(0, max);
}

type GraphUser = {
	id: string;
	displayName?: string;
	userPrincipalName?: string;
	mail?: string;
	department?: string;
	jobTitle?: string;
	officeLocation?: string;
	accountEnabled?: boolean;
	onPremisesSamAccountName?: string;
	employeeId?: string;
	manager?: { displayName?: string; userPrincipalName?: string };
};

type ManagedDevice = {
	id: string;
	deviceName?: string;
	userPrincipalName?: string;
	operatingSystem?: string;
	osVersion?: string;
	complianceState?: string;
	lastSyncDateTime?: string;
	serialNumber?: string;
};

/** Entra ID people, and (unless switched off) Intune's managed devices. */
export async function syncEntra(c: MicrosoftCredentials, o: MicrosoftOptions): Promise<SyncResult> {
	const graph = (o.graphBase || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
	const bearer = await token(c, "https://graph.microsoft.com/.default", o);
	const select = "id,displayName,userPrincipalName,mail,department,jobTitle,officeLocation,accountEnabled,onPremisesSamAccountName,employeeId";
	const users = await all<GraphUser>(
		`${graph}/users?$select=${select}&$expand=manager($select=displayName,userPrincipalName)&$top=999`,
		bearer,
		o,
		MAX_PEOPLE
	).catch((error) => {
		throw new IdentitySourceError(`Reading Entra ID users failed (needs User.Read.All): ${(error as Error).message}`);
	});
	const people: DirectoryPerson[] = users.map((u) => ({
		...emptyPerson(u.id),
		upn: u.userPrincipalName || "",
		email: u.mail || "",
		accountName: u.onPremisesSamAccountName || "",
		displayName: u.displayName || "",
		department: u.department || "",
		jobTitle: u.jobTitle || "",
		managerName: u.manager?.displayName || "",
		managerUpn: u.manager?.userPrincipalName || "",
		office: u.officeLocation || "",
		employeeId: u.employeeId || "",
		enabled: u.accountEnabled !== false,
	}));

	let devices: DirectoryDevice[] = [];
	if (o.includeIntune !== false) {
		const managed = await all<ManagedDevice>(
			`${graph}/deviceManagement/managedDevices?$select=id,deviceName,userPrincipalName,operatingSystem,osVersion,complianceState,lastSyncDateTime,serialNumber&$top=999`,
			bearer,
			o,
			MAX_DEVICES
		).catch((error) => {
			throw new IdentitySourceError(
				`Reading Intune devices failed (needs DeviceManagementManagedDevices.Read.All, or switch Intune off): ${(error as Error).message}`
			);
		});
		devices = managed
			.filter((d) => d.deviceName)
			.map((d) => ({
				...emptyDevice(d.id, d.deviceName || ""),
				serial: d.serialNumber || "",
				os: d.operatingSystem || "",
				osVersion: d.osVersion || "",
				primaryUser: d.userPrincipalName || "",
				lastSeen: d.lastSyncDateTime || null,
				compliance: d.complianceState || "",
			}));
	}
	return { people, devices };
}

type DefenderMachine = {
	id: string;
	computerDnsName?: string;
	osPlatform?: string;
	osVersion?: string;
	lastSeen?: string;
	healthStatus?: string;
	riskScore?: string;
	exposureLevel?: string;
};

const DEFENDER_RISK: Record<string, RiskLevel> = { none: "none", informational: "low", low: "low", medium: "medium", high: "high" };

/** Defender for Endpoint: machines, their risk and open alerts, and who signs in. */
export async function syncDefender(c: MicrosoftCredentials, o: MicrosoftOptions): Promise<SyncResult> {
	const api = (o.defenderBase || "https://api.securitycenter.microsoft.com/api").replace(/\/+$/, "");
	const bearer = await token(c, "https://api.securitycenter.microsoft.com/.default", o);
	const machines = await all<DefenderMachine>(`${api}/machines`, bearer, o, MAX_DEVICES).catch((error) => {
		throw new IdentitySourceError(`Reading Defender machines failed (needs Machine.Read.All): ${(error as Error).message}`);
	});
	// Open alerts per machine. Without Alert.Read.All the count is simply left at zero.
	const alerts = await all<{ machineId?: string; status?: string }>(
		`${api}/alerts?$filter=${encodeURIComponent("status ne 'Resolved'")}`,
		bearer,
		o,
		10_000
	).catch(() => []);
	const openAlerts = new Map<string, number>();
	for (const alert of alerts) if (alert.machineId) openAlerts.set(alert.machineId, (openAlerts.get(alert.machineId) || 0) + 1);

	const devices: DirectoryDevice[] = machines
		.filter((m) => m.computerDnsName)
		.map((m) => ({
			...emptyDevice(m.id, m.computerDnsName || ""),
			os: m.osPlatform || "",
			osVersion: m.osVersion || "",
			lastSeen: m.lastSeen || null,
			health: m.healthStatus || "",
			riskLevel: DEFENDER_RISK[String(m.riskScore || "").toLowerCase()] || "",
			openAlerts: openAlerts.get(m.id) || 0,
		}));

	// The most recent sign-in on each machine: one call per machine, so bounded.
	const queue = devices.slice(0, LOGON_LOOKUPS);
	await Promise.all(
		Array.from({ length: 5 }, async () => {
			for (let d = queue.shift(); d; d = queue.shift()) {
				const users = await gatewayJson<{ value?: { accountName?: string; accountDomain?: string; lastSeen?: string }[] }>(
					`${api}/machines/${encodeURIComponent(d.externalId)}/logonusers`,
					{ headers: { Authorization: `Bearer ${bearer}` } },
					o
				).catch(() => ({ value: [] }));
				const latest = (users.value || []).sort((a, b) => String(b.lastSeen).localeCompare(String(a.lastSeen)))[0];
				if (latest?.accountName) d.lastUser = latest.accountDomain ? `${latest.accountDomain}\\${latest.accountName}` : latest.accountName;
			}
		})
	);
	return { people: [], devices };
}
