import type { FieldDef } from "../datasource/types";
import { connectorIconPath } from "../icons";

// Document connectors: where the files agents may read live. One admin
// connection each; which folders an agent may read is decided per grant on
// the Documents page, never by the connection itself.

export const DOCUMENTS_CONNECTOR_PREFIX = "documents:";

export const DOCUMENT_CONNECTOR_TYPES = ["sharepoint", "onedrive", "onenote", "google_drive"] as const;
export type DocumentConnectorType = (typeof DOCUMENT_CONNECTOR_TYPES)[number];

export const isDocumentConnectorType = (type: unknown): type is DocumentConnectorType =>
	(DOCUMENT_CONNECTOR_TYPES as readonly string[]).includes(String(type || ""));

export const isDocumentConnectorId = (id: unknown) => String(id || "").startsWith(DOCUMENTS_CONNECTOR_PREFIX);

const redactField: FieldDef = {
	key: "redact",
	label: "Redact sensitive values",
	description: "Card numbers, national ids, keys and credentials are replaced before an agent reads a document.",
	kind: "switch",
	group: "settings",
	defaultValue: true,
};

const vaultField: FieldDef = {
	key: "secretVaultKey",
	label: "Secret from the Vault (optional)",
	description: "Read the secret from this Vault entry — which may point at your own secrets manager — instead of storing it here.",
	kind: "vault-key",
	group: "settings",
};

const microsoftFields = (extra: FieldDef[], secretHelp: string): FieldDef[] => [
	{ key: "tenantId", label: "Directory (tenant) id", kind: "text", group: "settings", placeholder: "00000000-0000-0000-0000-000000000000" },
	{ key: "clientId", label: "Application (client) id", kind: "text", group: "settings", placeholder: "00000000-0000-0000-0000-000000000000" },
	...extra,
	redactField,
	vaultField,
	{
		key: "clientSecret",
		label: "Client secret",
		description: secretHelp,
		kind: "password",
		group: "credentials",
	},
];

const DESCRIPTORS: {
	type: DocumentConnectorType;
	displayName: string;
	description: string;
	configFields: FieldDef[];
}[] = [
	{
		type: "sharepoint",
		displayName: "SharePoint",
		description: "Document libraries on your SharePoint sites, through a Microsoft Entra app registration.",
		configFields: microsoftFields([], "The app registration needs the Sites.Read.All application permission, admin-consented."),
	},
	{
		type: "onedrive",
		displayName: "OneDrive",
		description: "Named users' OneDrives, through a Microsoft Entra app registration (the same one as SharePoint works).",
		configFields: microsoftFields(
			[
				{
					key: "oneDriveUsers",
					label: "OneDrive users",
					description: "Sign-in addresses, comma separated. Only these users' drives are reachable.",
					kind: "text",
					group: "settings",
					placeholder: "policies@contoso.com, hr@contoso.com",
				},
			],
			"The app registration needs the Files.Read.All application permission, admin-consented."
		),
	},
	{
		type: "onenote",
		displayName: "OneNote",
		description:
			"Notebooks, through a Microsoft Entra app registration and one delegated sign-in (Microsoft no longer allows app-only OneNote access).",
		configFields: microsoftFields(
			[],
			"The app needs the Notes.Read.All, User.Read and offline_access delegated permissions and a Web redirect URI of <this site>/api/documents/oauth/callback. After saving, sign in once from the Documents page."
		),
	},
	{
		type: "google_drive",
		displayName: "Google Drive",
		description: "Files and shared drives shared with a Google Cloud service account (read-only).",
		configFields: [
			{
				key: "subject",
				label: "Act as user (optional)",
				description: "With domain-wide delegation, read what this Workspace user can read.",
				kind: "text",
				group: "settings",
				placeholder: "docs-bot@example.com",
			},
			redactField,
			vaultField,
			{
				key: "serviceAccountJson",
				label: "Service account key (JSON)",
				description: "Paste the whole key file. Share the folders agents may use with the service account's email.",
				kind: "password",
				group: "credentials",
			},
		],
	},
];

export function availableDocumentTypeDescriptors() {
	return DESCRIPTORS.map((d) => ({
		...d,
		category: "documents" as const,
		scope: "project" as const,
		declaredSignals: [] as string[],
		capabilities: { documents: true },
		icon: connectorIconPath(d.type),
	}));
}

export const documentTypeLabel = (type: string) => DESCRIPTORS.find((d) => d.type === type)?.displayName || type;

/** Settings a document connector keeps; anything else is dropped. The *Base keys are for tests and sovereign clouds. */
export const DOCUMENT_SETTING_KEYS: Record<DocumentConnectorType, string[]> = {
	sharepoint: ["tenantId", "clientId", "redact", "secretVaultKey", "graphBase", "authorityBase", "allowHttp", "allowPrivateNetwork"],
	onedrive: ["tenantId", "clientId", "oneDriveUsers", "redact", "secretVaultKey", "graphBase", "authorityBase", "allowHttp", "allowPrivateNetwork"],
	onenote: ["tenantId", "clientId", "redact", "secretVaultKey", "graphBase", "authorityBase", "allowHttp", "allowPrivateNetwork"],
	google_drive: ["subject", "redact", "secretVaultKey", "apiBase", "allowHttp", "allowPrivateNetwork"],
};

export const DOCUMENT_SECRET_KEYS: Record<DocumentConnectorType, string> = {
	sharepoint: "clientSecret",
	onedrive: "clientSecret",
	onenote: "clientSecret",
	google_drive: "serviceAccountJson",
};
