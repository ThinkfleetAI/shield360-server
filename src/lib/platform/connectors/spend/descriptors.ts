import getMessage from "@/constants/messages";
import type { FieldDef } from "../datasource/types";
import { connectorIconPath } from "../icons";

// AI spend connectors: what the vendors actually billed, and who holds their
// seats — to reconcile against Shield360's estimate from observed usage.

const messages = getMessage();

export const SPEND_CONNECTOR_PREFIX = "spend:";

export const SPEND_CONNECTOR_TYPES = [
	"openai_costs",
	"anthropic_costs",
	// SHIELD: vendor spend limits — each member's monthly limit set in Claude Enterprise.
	"claude_enterprise",
	"litellm_budgets",
	"openrouter",
	"github_copilot",
	"cursor",
	"chatgpt_enterprise",
	// SHIELD: Microsoft 365 Copilot — seats, usage by app, and interactions (m365-copilot/).
	"m365_copilot",
	"azure_openai",
	"aws_bedrock",
	"aws_costs",
	"azure_costs",
	"gcp_costs",
] as const;
export type SpendConnectorType = (typeof SPEND_CONNECTOR_TYPES)[number];

export const isSpendConnectorType = (type: unknown): type is SpendConnectorType =>
	(SPEND_CONNECTOR_TYPES as readonly string[]).includes(String(type || ""));

export const SPEND_SECRET_FIELDS: Record<SpendConnectorType, string[]> = {
	openai_costs: ["adminKey"],
	anthropic_costs: ["adminKey"],
	// SHIELD: analyticsKey is optional (SPEND_OPTIONAL_SECRET_FIELDS): with it the connector reads costs too.
	claude_enterprise: ["adminKey", "analyticsKey"],
	litellm_budgets: ["adminKey"],
	openrouter: ["managementKey"],
	github_copilot: ["token"],
	cursor: ["apiKey"],
	chatgpt_enterprise: ["apiKey"],
	m365_copilot: ["clientSecret"],
	azure_openai: ["clientSecret"],
	aws_bedrock: ["secretAccessKey"],
	aws_costs: ["secretAccessKey"],
	azure_costs: ["clientSecret"],
	gcp_costs: ["serviceAccountJson"],
};

export const SPEND_SETTING_KEYS: Record<SpendConnectorType, string[]> = {
	openai_costs: ["lookbackDays", "backfill", "apiBase"],
	anthropic_costs: ["lookbackDays", "backfill", "apiBase"],
	claude_enterprise: ["lookbackDays", "backfill", "apiBase"],
	litellm_budgets: ["baseUrl"],
	openrouter: ["apiBase"],
	github_copilot: ["org", "enterprise", "usageMetrics", "auditLog", "seatPrice", "lookbackDays", "apiBase"],
	cursor: ["seatPrice", "lookbackDays", "apiBase"],
	chatgpt_enterprise: ["workspaceId", "seatPrice", "lookbackDays", "apiBase"],
	m365_copilot: [
		"tenantId",
		"clientId",
		"seatPrice",
		"usageReports",
		"auditEvents",
		"interactionHistory",
		"interactionContent",
		"lookbackDays",
		"authorityBase",
		"graphBase",
		"graphBetaBase",
		"manageBase",
	],
	azure_openai: ["tenantId", "clientId", "subscriptions", "budgets", "lookbackDays", "backfill", "authorityBase", "managementBase"],
	aws_bedrock: ["accessKeyId", "accountId", "budgets", "lookbackDays", "backfill", "endpoint"],
	aws_costs: ["accessKeyId", "accountId", "budgets", "tagKey", "lookbackDays", "backfill", "endpoint"],
	azure_costs: ["tenantId", "clientId", "subscriptions", "budgets", "tagKey", "lookbackDays", "backfill", "authorityBase", "managementBase"],
	gcp_costs: ["billingTable", "labelKey", "lookbackDays", "backfill", "bigQueryBase"],
};

/** SHIELD: secrets a connector may go without. */
export const SPEND_OPTIONAL_SECRET_FIELDS: Partial<Record<SpendConnectorType, string[]>> = { claude_enterprise: ["analyticsKey"] };

export const SPEND_URL_SETTINGS = ["baseUrl", "apiBase", "authorityBase", "managementBase", "endpoint", "bigQueryBase", "graphBase", "graphBetaBase", "manageBase"];

const syncField: FieldDef = {
	key: "syncHours",
	label: "Sync every",
	kind: "select",
	group: "settings",
	defaultValue: "24",
	options: [
		{ value: "6", label: "6 hours" },
		{ value: "24", label: "Day" },
	],
	description: "Vendors publish costs daily. Use the test button to sync now.",
};

/** SHIELD: limits change whenever an administrator changes one; read them more often than daily costs. */
const limitsSyncField: FieldDef = {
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
	description: messages.VENDOR_LIMITS_SYNC_HELP,
};

/** SHIELD: vendor spend limits — whether a cloud connector reads the budgets set in the cloud's console. */
const budgetsField = (description: string): FieldDef => ({
	key: "budgets",
	label: messages.VENDOR_LIMITS_CLOUD_BUDGETS_LABEL,
	kind: "switch",
	group: "settings",
	defaultValue: true,
	description,
});

const awsAccountField: FieldDef = {
	key: "accountId",
	label: messages.VENDOR_LIMITS_AWS_ACCOUNT_LABEL,
	kind: "text",
	group: "settings",
	placeholder: "123456789012",
	description: messages.VENDOR_LIMITS_AWS_ACCOUNT_HELP,
};

const lookbackField: FieldDef = {
	key: "lookbackDays",
	label: "Days to read back",
	kind: "select",
	group: "settings",
	defaultValue: "31",
	options: [
		{ value: "7", label: "7 days" },
		{ value: "31", label: "31 days" },
		{ value: "90", label: "90 days" },
	],
	description: "Each sync re-reads this many days, so late corrections from the vendor are picked up. Older days are kept.",
};

const backfillField: FieldDef = {
	key: "backfill",
	label: "Import full history on the next sync",
	kind: "switch",
	group: "settings",
	defaultValue: true,
	description: "Reads everything the vendor keeps, once, then turns itself off; later syncs re-read only the days above. Turn it on again to re-import.",
};

const seatPrice = (defaultPrice: string, note: string): FieldDef => ({
	key: "seatPrice",
	label: "Price per seat per month (USD)",
	kind: "text",
	group: "settings",
	placeholder: defaultPrice,
	description: `${note} Leave blank for the list price. Your invoice is the authority; set your negotiated price to match it.`,
});

const vault = (field: string, what: string): FieldDef => ({
	key: `${field}VaultKey`,
	label: `${what} from the Vault (optional)`,
	description: `Read the ${what.toLowerCase()} from this Vault entry — which may point at your own secrets manager — instead of storing it here.`,
	kind: "vault-key",
	group: "settings",
});

const secret = (key: string, label: string, description?: string): FieldDef => ({ key, label, kind: "password", group: "credentials", description });

const DESCRIPTORS: { type: SpendConnectorType; displayName: string; description: string; configFields: FieldDef[] }[] = [
	{
		type: "openai_costs",
		displayName: "OpenAI API costs",
		description: "Daily API costs by project and line item, from OpenAI's Admin API.",
		configFields: [
			lookbackField,
			backfillField,
			syncField,
			vault("adminKey", "Admin key"),
			secret("adminKey", "Admin key", "An organization admin key (platform.openai.com → Settings → Admin keys); it can read usage and costs."),
		],
	},
	{
		type: "anthropic_costs",
		displayName: "Anthropic API costs",
		description: "Daily API costs by workspace and model, from Anthropic's Admin API cost report.",
		configFields: [
			lookbackField,
			backfillField,
			syncField,
			vault("adminKey", "Admin key"),
			secret("adminKey", "Admin key", "An Admin API key (console.anthropic.com → Settings → Admin keys), starting sk-ant-admin."),
		],
	},
	// SHIELD: vendor spend limits.
	{
		type: "claude_enterprise",
		displayName: messages.VENDOR_LIMITS_CLAUDE_ENTERPRISE_NAME,
		description: messages.VENDOR_LIMITS_CLAUDE_ENTERPRISE_DESCRIPTION,
		configFields: [
			limitsSyncField,
			{ ...lookbackField, description: messages.CLAUDE_ENTERPRISE_COSTS_LOOKBACK_HELP },
			{ ...backfillField, description: messages.CLAUDE_ENTERPRISE_COSTS_BACKFILL_HELP },
			vault("adminKey", "Admin key"),
			secret("adminKey", "Admin key", messages.VENDOR_LIMITS_CLAUDE_ENTERPRISE_KEY_HELP),
			// SHIELD: optional — each member's daily costs from the Claude Enterprise Analytics API.
			{ ...vault("analyticsKey", "Analytics key"), label: messages.CLAUDE_ENTERPRISE_ANALYTICS_VAULT_LABEL, description: messages.CLAUDE_ENTERPRISE_ANALYTICS_VAULT_HELP },
			secret("analyticsKey", messages.CLAUDE_ENTERPRISE_ANALYTICS_KEY_LABEL, messages.CLAUDE_ENTERPRISE_ANALYTICS_KEY_HELP),
		],
	},
	{
		type: "litellm_budgets",
		displayName: messages.VENDOR_LIMITS_LITELLM_NAME,
		description: messages.VENDOR_LIMITS_LITELLM_DESCRIPTION,
		configFields: [
			{ key: "baseUrl", label: messages.VENDOR_LIMITS_LITELLM_URL_LABEL, kind: "text", group: "settings", placeholder: "https://litellm.example.com" },
			limitsSyncField,
			vault("adminKey", "Admin key"),
			secret("adminKey", "Admin key", messages.VENDOR_LIMITS_LITELLM_KEY_HELP),
		],
	},
	{
		type: "openrouter",
		displayName: messages.VENDOR_LIMITS_OPENROUTER_NAME,
		description: messages.VENDOR_LIMITS_OPENROUTER_DESCRIPTION,
		configFields: [
			limitsSyncField,
			vault("managementKey", "Management key"),
			secret("managementKey", "Management key", messages.VENDOR_LIMITS_OPENROUTER_KEY_HELP),
		],
	},
	{
		type: "github_copilot",
		displayName: "GitHub Copilot",
		description: "Copilot seats, who holds them and when each was last used; seat costs from the seat price; daily usage per person, editor, language and model; and, on Enterprise Cloud, Copilot audit events.",
		configFields: [
			{ key: "org", label: "GitHub organization", kind: "text", group: "settings", placeholder: "contoso" },
			// SHIELD: GitHub Copilot usage, seat activity and audit events (lib/platform/copilot).
			{
				key: "enterprise",
				label: messages.COPILOT_CONNECTOR_FIELD_ENTERPRISE,
				description: messages.COPILOT_CONNECTOR_FIELD_ENTERPRISE_HELP,
				kind: "text",
				group: "settings",
				placeholder: "contoso-enterprise",
			},
			{
				key: "usageMetrics",
				label: messages.COPILOT_CONNECTOR_FIELD_USAGE,
				description: messages.COPILOT_CONNECTOR_FIELD_USAGE_HELP,
				kind: "switch",
				group: "settings",
				defaultValue: true,
			},
			{
				key: "auditLog",
				label: messages.COPILOT_CONNECTOR_FIELD_AUDIT,
				description: messages.COPILOT_CONNECTOR_FIELD_AUDIT_HELP,
				kind: "switch",
				group: "settings",
				defaultValue: false,
			},
			seatPrice("19", "Business is $19, Enterprise $39."),
			lookbackField,
			syncField,
			vault("token", "Token"),
			secret("token", "Token", messages.COPILOT_CONNECTOR_TOKEN_HELP),
		],
	},
	{
		type: "cursor",
		displayName: "Cursor",
		description: "Cursor team seats, each member's last active day, and usage billed beyond the included requests.",
		configFields: [
			seatPrice("40", "Business is $40."),
			lookbackField,
			syncField,
			vault("apiKey", "Admin API key"),
			secret("apiKey", "Admin API key", "Team settings → Advanced → Admin API keys."),
		],
	},
	{
		type: "chatgpt_enterprise",
		displayName: "ChatGPT Enterprise",
		description: "ChatGPT Enterprise seats and who holds them, through the Enterprise Compliance API.",
		configFields: [
			{ key: "workspaceId", label: "Workspace id", kind: "text", group: "settings" },
			seatPrice("60", "Enterprise is priced by contract."),
			lookbackField,
			syncField,
			vault("apiKey", "Compliance API key"),
			secret("apiKey", "Compliance API key", "OpenAI enables the Compliance API for Enterprise workspaces on request."),
		],
	},
	{
		type: "m365_copilot",
		displayName: "Microsoft 365 Copilot",
		description:
			"Copilot licenses and who holds them, each person's Copilot use by app (Word, Excel, PowerPoint, Outlook, Teams, Copilot Chat), and, when switched on, Copilot interactions from the audit log.",
		configFields: [
			{ key: "tenantId", label: "Directory (tenant) id", kind: "text", group: "settings" },
			{ key: "clientId", label: "Application (client) id", kind: "text", group: "settings" },
			seatPrice("30", "Microsoft's list price is $30 per user per month."),
			{
				key: "usageReports",
				label: "Read Copilot usage by app",
				kind: "switch",
				group: "settings",
				defaultValue: true,
				description: "Each licensed person's last Copilot use in each app, which tells used seats from idle ones. Needs Reports.Read.All.",
			},
			{
				key: "auditEvents",
				label: "Read Copilot interactions from the audit log",
				kind: "switch",
				group: "settings",
				defaultValue: false,
				description:
					"Metadata of each Copilot interaction from Microsoft Purview audit: who, when, in which app, and whether labeled files were used. Never prompts or file names. Needs ActivityFeed.Read on Office 365 Management APIs, and auditing on.",
			},
			{
				key: "interactionHistory",
				label: "Read Copilot interaction history",
				kind: "switch",
				group: "settings",
				defaultValue: false,
				description: "Each prompt and response's app, type and time from the Copilot interaction export API. Needs AiEnterpriseInteraction.Read.All.",
			},
			{
				key: "interactionContent",
				label: "Keep the text of prompts and responses",
				kind: "switch",
				group: "settings",
				defaultValue: false,
				description: "Off keeps metadata only. On keeps each prompt and response's text, encrypted, for compliance review. Needs interaction history on.",
			},
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "Client secret", "From the app registration's Certificates & secrets. Grant only the application permissions the parts you switch on need, and grant admin consent."),
		],
	},
	{
		type: "azure_openai",
		displayName: "Azure OpenAI (Cost Management)",
		description: "Daily Azure OpenAI and AI Foundry costs by resource group and meter, from Azure Cost Management.",
		configFields: [
			{ key: "tenantId", label: "Directory (tenant) id", kind: "text", group: "settings" },
			{ key: "clientId", label: "Application (client) id", kind: "text", group: "settings" },
			{
				key: "subscriptions",
				label: "Subscription ids",
				kind: "text",
				group: "settings",
				description: "Comma separated. Give the app the Cost Management Reader role on each.",
			},
			budgetsField(messages.VENDOR_LIMITS_AZURE_BUDGETS_HELP),
			lookbackField,
			backfillField,
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "Client secret"),
		],
	},
	{
		type: "aws_bedrock",
		displayName: "Amazon Bedrock (Cost Explorer)",
		description: "Daily Amazon Bedrock costs — including marketplace models — by service and usage type, from AWS Cost Explorer.",
		configFields: [
			{ key: "accessKeyId", label: "Access key id", kind: "text", group: "settings", description: "An IAM user's access key, allowed ce:GetCostAndUsage and, optionally, ce:GetDimensionValues (which narrows the query to the Bedrock services); temporary role keys are not supported. Cost Explorer charges $0.01 per request." },
			awsAccountField,
			budgetsField(messages.VENDOR_LIMITS_AWS_BUDGETS_HELP),
			lookbackField,
			backfillField,
			syncField,
			vault("secretAccessKey", "Secret access key"),
			secret("secretAccessKey", "Secret access key"),
		],
	},
	{
		type: "aws_costs",
		displayName: "AWS (Cost Explorer, all services)",
		description: "Daily AWS costs for every service, by a cost allocation tag or by account, from AWS Cost Explorer. Kept apart from AI spend; shown on Costs → Cloud.",
		configFields: [
			{ key: "accessKeyId", label: "Access key id", kind: "text", group: "settings", description: "An IAM user's access key, allowed ce:GetCostAndUsage only; temporary role keys are not supported. Cost Explorer charges $0.01 per request." },
			{
				key: "tagKey",
				label: "Cost allocation tag",
				kind: "text",
				group: "settings",
				placeholder: "Project",
				description: "The tag that names the project or team a resource belongs to. Must be activated as a cost allocation tag in Billing. Leave blank to group by account.",
			},
			awsAccountField,
			budgetsField(messages.VENDOR_LIMITS_AWS_BUDGETS_HELP),
			lookbackField,
			backfillField,
			syncField,
			vault("secretAccessKey", "Secret access key"),
			secret("secretAccessKey", "Secret access key"),
		],
	},
	{
		type: "azure_costs",
		displayName: "Azure (Cost Management, all services)",
		description: "Daily Azure costs for every service, by resource group or tag, from Azure Cost Management. Kept apart from AI spend; shown on Costs → Cloud.",
		configFields: [
			{ key: "tenantId", label: "Directory (tenant) id", kind: "text", group: "settings" },
			{ key: "clientId", label: "Application (client) id", kind: "text", group: "settings" },
			{
				key: "subscriptions",
				label: "Subscription ids",
				kind: "text",
				group: "settings",
				description: "Comma separated. Give the app the Cost Management Reader role on each.",
			},
			{
				key: "tagKey",
				label: "Tag",
				kind: "text",
				group: "settings",
				placeholder: "project",
				description: "The tag that names the project or team a resource belongs to. Leave blank to group by resource group.",
			},
			budgetsField(messages.VENDOR_LIMITS_AZURE_BUDGETS_HELP),
			lookbackField,
			backfillField,
			syncField,
			vault("clientSecret", "Client secret"),
			secret("clientSecret", "Client secret"),
		],
	},
	{
		type: "gcp_costs",
		displayName: "Google Cloud (billing export)",
		description: "Daily Google Cloud costs for every service, including Vertex AI and Gemini, by project or label, from the billing export in BigQuery. Kept apart from AI spend; shown on Costs → Cloud.",
		configFields: [
			{
				key: "billingTable",
				label: "Billing export table",
				kind: "text",
				group: "settings",
				placeholder: "my-project.billing.gcp_billing_export_v1_XXXXXX_XXXXXX_XXXXXX",
				description: "The standard usage cost export table, as project.dataset.table. Billing → Billing export → BigQuery export.",
			},
			{
				key: "labelKey",
				label: "Label",
				kind: "text",
				group: "settings",
				placeholder: "team",
				description: "The resource label that names the project or team. Leave blank to group by Google Cloud project.",
			},
			lookbackField,
			backfillField,
			syncField,
			vault("serviceAccountJson", "Service account key"),
			secret("serviceAccountJson", "Service account key (JSON)", "A service account key file's contents. The account needs BigQuery Job User on the project named in the table, which runs the query, and BigQuery Data Viewer on the export dataset."),
		],
	},
];

/**
 * SHIELD: connector types that read only spend limits, no costs or seats.
 * A Claude Enterprise connector with an Analytics API key reads costs too
 * (spend/sync.ts readsCosts); without one it is limit-only.
 */
export const LIMIT_ONLY_SPEND_TYPES: readonly string[] = ["claude_enterprise", "litellm_budgets", "openrouter"];

/** Connector types that bill for a cloud as a whole; their rows are kept out of the AI figures. */
export const CLOUD_SPEND_CONNECTOR_TYPES: readonly SpendConnectorType[] = ["aws_costs", "azure_costs", "gcp_costs"];

export function availableSpendTypeDescriptors() {
	return DESCRIPTORS.map((d) => ({
		...d,
		category: "spend" as const,
		scope: "project" as const,
		declaredSignals: [] as string[],
		capabilities: { spend: true },
		icon: connectorIconPath(d.type),
	}));
}

/** A spend source's name; a source no connector type describes reads as `fallback` (the product it billed), never as its key. */
export const spendTypeLabel = (type: string, fallback?: string) => DESCRIPTORS.find((d) => d.type === type)?.displayName || fallback || type;
