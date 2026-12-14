import { deleteConnectorDirectory } from "@/lib/platform/identity/sync";
import { pullCrud } from "../pull/crud";
import {
	IDENTITY_CONNECTOR_PREFIX,
	IDENTITY_SECRET_FIELDS,
	IDENTITY_SETTING_KEYS,
	IDENTITY_URL_SETTINGS,
	IdentityConnectorType,
	isIdentityConnectorType,
} from "./descriptors";

// Identity & security connectors on the shared scheduled-connector plumbing.

const REQUIRED: Partial<Record<IdentityConnectorType, [string, string]>> = {
	okta: ["orgUrl", "the Okta org URL"],
	google_workspace: ["adminEmail", "the Workspace admin to act as"],
	jamf: ["instanceUrl", "the Jamf Pro URL"],
	kandji: ["apiUrl", "the Kandji API URL"],
	sentinelone: ["consoleUrl", "the SentinelOne console URL"],
};

export const identityConnectors = pullCrud<IdentityConnectorType>({
	category: "identity",
	prefix: IDENTITY_CONNECTOR_PREFIX,
	isType: isIdentityConnectorType,
	settingKeys: IDENTITY_SETTING_KEYS,
	secretFields: IDENTITY_SECRET_FIELDS,
	urlSettings: IDENTITY_URL_SETTINGS,
	validate(type, s) {
		if ((type === "entra_id" || type === "defender_endpoint") && (!s.tenantId || !s.clientId)) {
			return "Set the directory (tenant) id and the application (client) id.";
		}
		if ((type === "crowdstrike" || type === "jamf") && !s.clientId) return "Set the API client id.";
		const need = REQUIRED[type];
		return need && !s[need[0]] ? `Set ${need[1]}.` : null;
	},
	onDelete: deleteConnectorDirectory,
});
