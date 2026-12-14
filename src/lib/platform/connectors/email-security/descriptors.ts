import type { FieldDef } from "../datasource/types";
import { connectorIconPath } from "../icons";

export const EMAIL_SECURITY_CONNECTOR_PREFIX = "email_security:";

export const EMAIL_SECURITY_CONNECTOR_TYPES = ["m365_mail"] as const;
export type EmailSecurityConnectorType = (typeof EMAIL_SECURITY_CONNECTOR_TYPES)[number];

export const isEmailSecurityConnectorType = (type: unknown): type is EmailSecurityConnectorType =>
	(EMAIL_SECURITY_CONNECTOR_TYPES as readonly string[]).includes(String(type || ""));
export const isEmailSecurityConnectorId = (id: unknown) =>
	String(id || "").startsWith(EMAIL_SECURITY_CONNECTOR_PREFIX);

export const EMAIL_SECURITY_SECRET_FIELDS: Record<EmailSecurityConnectorType, string[]> = {
	m365_mail: ["clientSecret"],
};

export const EMAIL_SECURITY_SETTING_KEYS: Record<EmailSecurityConnectorType, string[]> = {
	m365_mail: ["tenantId", "clientId", "graphBase", "authorityBase", "maxMessagesPerRun"],
};

export const EMAIL_SECURITY_URL_SETTINGS = ["graphBase", "authorityBase"];

const syncField: FieldDef = {
	key: "syncHours",
	label: "Scan every",
	kind: "select",
	group: "settings",
	defaultValue: "1",
	options: [
		{ value: "1", label: "Hour" },
		{ value: "6", label: "6 hours" },
		{ value: "24", label: "Day" },
	],
	description: "Use the test button to scan now.",
};

const vault = (field: string, what: string): FieldDef => ({
	key: `${field}VaultKey`,
	label: `${what} from the Vault (optional)`,
	description: `Read the ${what.toLowerCase()} from this Vault entry instead of storing it here.`,
	kind: "vault-key",
	group: "settings",
});

const secret = (key: string, label: string, placeholder?: string): FieldDef => ({
	key,
	label,
	kind: "password",
	group: "credentials",
	placeholder,
});

const DESCRIPTORS: Array<{ type: EmailSecurityConnectorType; displayName: string; description: string; configFields: FieldDef[] }> = [
	{
		type: "m365_mail",
		displayName: "Microsoft 365 Email",
		description: "Scan inbound email across all mailboxes for phishing, BEC, and social engineering threats using Microsoft Graph Mail.Read (app-only, admin consent).",
		configFields: [
			{ key: "tenantId", label: "Tenant (directory) ID", kind: "text", group: "settings", placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" },
			{ key: "clientId", label: "Application (client) ID", kind: "text", group: "settings", placeholder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" },
			secret("clientSecret", "Client secret"),
			vault("clientSecret", "Client secret"),
			syncField,
			{ key: "maxMessagesPerRun", label: "Max messages per scan", kind: "text", group: "settings", defaultValue: "500", description: "Limit messages processed per scan to control Graph API quota." },
		],
	},
];

export function availableEmailSecurityTypeDescriptors() {
	return DESCRIPTORS.map((d) => ({
		type: d.type,
		category: "email_security" as const,
		displayName: d.displayName,
		description: d.description,
		scope: "project" as const,
		configFields: d.configFields,
		capabilities: { emailSecurity: true },
		icon: connectorIconPath(d.type) || connectorIconPath("entra_id"),
	}));
}
