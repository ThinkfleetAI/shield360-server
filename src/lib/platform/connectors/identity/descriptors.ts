import type { FieldDef } from "../datasource/types";
import { connectorIconPath } from "../icons";
import { allowPrivateNetworkField } from "../datasource/config-fields";
import { DATADOG_SITES, RAPID7_REGIONS } from "@/lib/platform/identity/constants";

// Identity and security connectors: the organisation's own record of who
// people are and what state their computers are in, pulled on a schedule so
// person and computer pages — and reports by department — can show it.

export const IDENTITY_CONNECTOR_PREFIX = "identity:";

export const IDENTITY_CONNECTOR_TYPES = [
	"entra_id",
	"okta",
	"google_workspace",
	"defender_endpoint",
	"crowdstrike",
	"sentinelone",
	"jamf",
	"kandji",
	"rapid7_insightvm",
	"datadog",
] as const;
export type IdentityConnectorType = (typeof IDENTITY_CONNECTOR_TYPES)[number];

export const isIdentityConnectorType = (type: unknown): type is IdentityConnectorType =>
	(IDENTITY_CONNECTOR_TYPES as readonly string[]).includes(String(type || ""));
export const isIdentityConnectorId = (id: unknown) => String(id || "").startsWith(IDENTITY_CONNECTOR_PREFIX);

/** The secrets each type needs. Each may instead come from a Vault entry named in `<field>VaultKey`. */
export const IDENTITY_SECRET_FIELDS: Record<IdentityConnectorType, string[]> = {
	entra_id: ["clientSecret"],
	defender_endpoint: ["clientSecret"],
	crowdstrike: ["clientSecret"],
	rapid7_insightvm: ["apiKey"],
	datadog: ["apiKey", "appKey"],
	okta: ["apiToken"],
	google_workspace: ["serviceAccountJson"],
	jamf: ["clientSecret"],
	kandji: ["apiToken"],
	sentinelone: ["apiToken"],
};

/** Settings kept per type; anything else is dropped. The *Base keys are for tests and sovereign clouds. */
export const IDENTITY_SETTING_KEYS: Record<IdentityConnectorType, string[]> = {
	entra_id: ["tenantId", "clientId", "includeIntune", "graphBase", "authorityBase"],
	defender_endpoint: ["tenantId", "clientId", "defenderBase", "authorityBase"],
	crowdstrike: ["cloud", "clientId", "apiBase"],
	rapid7_insightvm: ["region", "apiBase"],
	datadog: ["site", "apiBase"],
	okta: ["orgUrl"],
	google_workspace: ["adminEmail", "apiBase"],
	jamf: ["instanceUrl", "clientId"],
	kandji: ["apiUrl"],
	sentinelone: ["consoleUrl"],
};

/** Settings that are the address of the customer's own instance; must be http(s) URLs. */
export const IDENTITY_URL_SETTINGS = ["graphBase", "authorityBase", "defenderBase", "apiBase", "orgUrl", "instanceUrl", "apiUrl", "consoleUrl"];
export const COMMON_SETTING_KEYS = ["syncHours", "allowHttp", "allowPrivateNetwork"];

const syncField: FieldDef = {
	key: "syncHours",
	label: "Sync every",
	kind: "select",
	group: "settings",
	defaultValue: "6",
	options: [
		{ value: "1", label: "Hour" },
		{ value: "6", label: "6 hours" },
		{ value: "24", label: "Day" },
	],
	description: "Use the test button to sync now.",
};

const vault = (field: string, what: string): FieldDef => ({
	key: `${field}VaultKey`,
	label: `${what} from the Vault (optional)`,
	description: `Read the ${what.toLowerCase()} from this Vault entry — which may point at your own secrets manager — instead of storing it here.`,
	kind: "vault-key",
	group: "settings",
});

const secret = (key: string, label: string, description?: string): FieldDef => ({ key, label, kind: "password", group: "credentials", description });

/**
 * SHIELD: for a self-hosted instance (Jamf Pro, Kandji, SentinelOne on a
 * private network): the same opt-in switch data-source and memory connectors
 * have. Off by default; only someone who may create or update connectors can
 * save it; cloud metadata addresses stay blocked when it is on.
 */
const selfHostedNetworkField = (): FieldDef => allowPrivateNetworkField();

const MS_IDS: FieldDef[] = [
	{ key: "tenantId", label: "Directory (tenant) id", kind: "text", group: "settings", placeholder: "00000000-0000-0000-0000-000000000000" },
	{ key: "clientId", label: "Application (client) id", kind: "text", group: "settings", placeholder: "00000000-0000-0000-0000-000000000000" },
];

const url = (key: string, label: string, placeholder: string, description?: string): FieldDef => ({
	key,
	label,
	kind: "url",
	group: "settings",
	placeholder,
	description,
});

const DESCRIPTORS: { type: IdentityConnectorType; displayName: string; description: string; configFields: FieldDef[] }[] = [
	{
		type: "entra_id",
		displayName: "Microsoft Entra ID + Intune",
		description: "People (department, title, manager, office) from Entra ID, and each managed computer's owner from Intune.",
		configFields: [
			...MS_IDS,
			{
				key: "includeIntune",
				label: "Include Intune devices",
				description: "Each managed computer's owner and compliance. Needs DeviceManagementManagedDevices.Read.All.",
				kind: "switch",
				group: "settings",
				defaultValue: true,
			},
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "Client secret", "Application permissions, admin-consented: User.Read.All (and DeviceManagementManagedDevices.Read.All for Intune)."),
		],
	},
	{
		type: "okta",
		displayName: "Okta",
		description: "People (department, title, manager, location) from your Okta directory.",
		configFields: [
			url("orgUrl", "Okta org URL", "https://contoso.okta.com"),
			syncField,
			vault("apiToken", "API token"),
			secret("apiToken", "API token", "A token from a read-only admin (Security → API → Tokens)."),
		],
	},
	{
		type: "google_workspace",
		displayName: "Google Workspace",
		description: "People (department, title, manager, building) from the Workspace directory.",
		configFields: [
			{
				key: "adminEmail",
				label: "Act as admin",
				kind: "text",
				group: "settings",
				placeholder: "it-admin@contoso.com",
				description: "A Workspace admin the service account acts as through domain-wide delegation.",
			},
			syncField,
			vault("serviceAccountJson", "Service account key"),
			secret(
				"serviceAccountJson",
				"Service account key (JSON)",
				"Grant it domain-wide delegation for https://www.googleapis.com/auth/admin.directory.user.readonly."
			),
		],
	},
	{
		type: "defender_endpoint",
		displayName: "Microsoft Defender for Endpoint",
		description: "Each computer's risk level, open alerts, health, and who last signed in.",
		configFields: [
			...MS_IDS,
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "Client secret", "WindowsDefenderATP application permissions: Machine.Read.All, plus Alert.Read.All (open alerts) and User.Read.All (last signed-in user)."),
		],
	},
	{
		type: "crowdstrike",
		displayName: "CrowdStrike Falcon",
		description: "Every host with the Falcon sensor, who last signed in, and open alerts.",
		configFields: [
			{
				key: "cloud",
				label: "Falcon cloud",
				kind: "select",
				group: "settings",
				defaultValue: "us-1",
				options: [
					{ value: "us-1", label: "US-1" },
					{ value: "us-2", label: "US-2" },
					{ value: "eu-1", label: "EU-1" },
					{ value: "us-gov-1", label: "US-GOV-1" },
				],
			},
			{ key: "clientId", label: "API client id", kind: "text", group: "settings" },
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "API client secret", "An API client with the Hosts: Read and Alerts: Read scopes."),
		],
	},
	{
		type: "sentinelone",
		displayName: "SentinelOne",
		description: "Every endpoint with the SentinelOne agent, active threats, and who last signed in.",
		configFields: [
			url("consoleUrl", "Management console URL", "https://usea1-contoso.sentinelone.net"),
			syncField,
			selfHostedNetworkField(),
			vault("apiToken", "API token"),
			secret("apiToken", "API token", "A service user's token; the Viewer role is enough."),
		],
	},
	{
		type: "jamf",
		displayName: "Jamf Pro",
		description: "Every managed Mac, its assigned user, OS and serial.",
		configFields: [
			url("instanceUrl", "Jamf Pro URL", "https://contoso.jamfcloud.com"),
			{ key: "clientId", label: "API client id", kind: "text", group: "settings" },
			syncField,
			selfHostedNetworkField(),
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "API client secret", "An API client whose role has Read Computers."),
		],
	},
	{
		type: "kandji",
		displayName: "Kandji",
		description: "Every managed Apple device, its assigned user, OS and blueprint.",
		configFields: [
			url("apiUrl", "Kandji API URL", "https://contoso.api.kandji.io", "Settings → Access → API URL (EU tenants: .api.eu.kandji.io)."),
			syncField,
			selfHostedNetworkField(),
			vault("apiToken", "API token"),
			secret("apiToken", "API token", "A token with Device list access."),
		],
	},
	{
		type: "rapid7_insightvm",
		displayName: "Rapid7 InsightVM",
		description: "Each asset's risk score and critical and severe vulnerability counts.",
		configFields: [
			{
				key: "region",
				label: "Insight region",
				kind: "select",
				group: "settings",
				defaultValue: "us",
				options: RAPID7_REGIONS.map((r) => ({ value: r, label: r.toUpperCase() })),
			},
			syncField,
			vault("apiKey", "API key"),
			secret("apiKey", "Insight platform API key", "A user or organization key from the Insight platform (read access is enough)."),
		],
	},
	{
		type: "datadog",
		displayName: "Datadog",
		description: "Hosts the Datadog Agent reports, with OS and the integrations running — mostly servers AI workloads run on.",
		configFields: [
			{
				key: "site",
				label: "Datadog site",
				kind: "select",
				group: "settings",
				defaultValue: "datadoghq.com",
				options: DATADOG_SITES.map((s) => ({ value: s, label: s })),
			},
			syncField,
			vault("apiKey", "API key"),
			vault("appKey", "Application key"),
			secret("apiKey", "API key"),
			secret("appKey", "Application key", "Needs the hosts_read scope."),
		],
	},
];

export function availableIdentityTypeDescriptors() {
	return DESCRIPTORS.map((d) => ({
		...d,
		category: "identity" as const,
		scope: "project" as const,
		declaredSignals: [] as string[],
		capabilities: { identity: true },
		icon: connectorIconPath(d.type),
	}));
}

export const identityTypeLabel = (type: string) => DESCRIPTORS.find((d) => d.type === type)?.displayName || type;
