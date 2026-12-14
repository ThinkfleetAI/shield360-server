import getMessage from "@/constants/messages";
import { deleteSpendData } from "@/lib/platform/spend/sync";
import { pullCrud } from "../pull/crud";
import {
	SPEND_CONNECTOR_PREFIX,
	SPEND_OPTIONAL_SECRET_FIELDS,
	SPEND_SECRET_FIELDS,
	SPEND_SETTING_KEYS,
	SPEND_URL_SETTINGS,
	SpendConnectorType,
	isSpendConnectorType,
} from "./descriptors";

// AI spend connectors on the shared scheduled-connector plumbing.

export const spendConnectors = pullCrud<SpendConnectorType>({
	category: "spend",
	prefix: SPEND_CONNECTOR_PREFIX,
	isType: isSpendConnectorType,
	settingKeys: SPEND_SETTING_KEYS,
	secretFields: SPEND_SECRET_FIELDS,
	// SHIELD: the Claude Enterprise Analytics API key is optional.
	optionalSecretFields: SPEND_OPTIONAL_SECRET_FIELDS,
	urlSettings: SPEND_URL_SETTINGS,
	defaults: { syncHours: "24", lookbackDays: "31", backfill: true },
	validate(type, s) {
		if (s.seatPrice && !(Number(s.seatPrice) >= 0)) return "The seat price must be a number.";
		if (type === "github_copilot" && !/^[A-Za-z0-9-]{1,39}$/.test(String(s.org || ""))) return "Set the GitHub organization.";
		// SHIELD: the enterprise slug is optional; when set it must be one.
		if (type === "github_copilot" && s.enterprise && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(String(s.enterprise))) return getMessage().COPILOT_CONNECTOR_ENTERPRISE_INVALID;
		if (type === "chatgpt_enterprise" && !s.workspaceId) return "Set the ChatGPT workspace id.";
		// SHIELD: Microsoft 365 Copilot.
		if (type === "m365_copilot") {
			if (!/^[A-Za-z0-9.-]{1,253}$/.test(String(s.tenantId || "")) || !/^[0-9a-fA-F-]{36}$/.test(String(s.clientId || ""))) {
				return "Set the directory (tenant) id and the application (client) id.";
			}
			if (s.interactionContent === true && s.interactionHistory !== true) return "Keeping prompt and response text needs interaction history switched on.";
		}
		if (type === "azure_openai") {
			if (!s.tenantId || !s.clientId) return "Set the directory (tenant) id and the application (client) id.";
			const subs = String(s.subscriptions || "").split(",").map((x) => x.trim()).filter(Boolean);
			if (!subs.length || subs.some((x) => !/^[0-9a-fA-F-]{36}$/.test(x))) return "Give one or more Azure subscription ids, comma separated.";
		}
		if ((type === "aws_bedrock" || type === "aws_costs") && !/^[A-Z0-9]{16,128}$/.test(String(s.accessKeyId || ""))) return "Set the AWS access key id.";
		if (type === "azure_costs") {
			if (!s.tenantId || !s.clientId) return "Set the directory (tenant) id and the application (client) id.";
			const subs = String(s.subscriptions || "").split(",").map((x) => x.trim()).filter(Boolean);
			if (!subs.length || subs.some((x) => !/^[0-9a-fA-F-]{36}$/.test(x))) return "Give one or more Azure subscription ids, comma separated.";
		}
		if ((type === "aws_costs" || type === "azure_costs") && s.tagKey && !/^[A-Za-z0-9_.:/=+@-]{1,128}$/.test(String(s.tagKey))) return "The tag key has characters a tag cannot have.";
		// SHIELD: vendor spend limits.
		if ((type === "aws_bedrock" || type === "aws_costs") && s.accountId && !/^\d{12}$/.test(String(s.accountId).trim())) return getMessage().VENDOR_LIMITS_AWS_ACCOUNT_INVALID;
		if (type === "litellm_budgets" && !String(s.baseUrl || "").trim()) return getMessage().VENDOR_LIMITS_LITELLM_URL_REQUIRED;
		if (type === "gcp_costs") {
			if (!/^[a-z][a-z0-9-]{4,29}\.[A-Za-z0-9_]{1,1024}\.[A-Za-z0-9_*]{1,1024}$/.test(String(s.billingTable || ""))) return "Set the billing export table as project.dataset.table.";
			if (s.labelKey && !/^[a-z][a-z0-9_-]{0,62}$/.test(String(s.labelKey))) return "A Google Cloud label key is lower case letters, digits, hyphens and underscores.";
		}
		return null;
	},
	onDelete: deleteSpendData,
});
