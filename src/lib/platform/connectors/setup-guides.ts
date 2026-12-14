import { docsPageUrl } from "@/constants/documentation-links";

/**
 * Where each connector type's step-by-step setup guide lives in the docs, and
 * which form fields deep-link to a specific step. Paths are docs/docs.json page
 * paths; anchors are heading slugs on that page. A test reads the docs to check
 * every page and anchor here exists, so a renamed heading fails CI.
 *
 * The "What you'll need" checklist text lives in messages (CONNECTOR_SETUP_NEEDS).
 */
export interface ConnectorSetupGuide {
	/** docs.json page path, e.g. "latest/shield360/connectors/identity". */
	page: string;
	/** Heading slug of the connector's section on that page. */
	anchor: string;
	/** Field key → heading slug of the step that explains what to put there. */
	fields?: Record<string, string>;
}

const PAGES = {
	datasource: "latest/shield360/connectors/datasource",
	memory: "latest/shield360/connectors/memory",
	scanner: "latest/shield360/connectors/scanner",
	identity: "latest/shield360/connectors/identity",
	spend: "latest/shield360/connectors/spend",
	documents: "latest/shield360/connectors/documents",
	// SHIELD: Microsoft 365 Copilot has a page of its own.
	m365Copilot: "latest/shield360/connectors/m365-copilot",
	// SHIELD: cost per end customer — the builder's Base316.
	base316: "latest/shield360/connectors/base316",
	detectors: "latest/shield360/sensitive-data/detectors",
} as const;

export const CONNECTOR_SETUP_GUIDES: Record<string, ConnectorSetupGuide> = {
	// Data sources
	clickhouse: { page: PAGES.datasource, anchor: "set-up-clickhouse" },
	tempo: { page: PAGES.datasource, anchor: "set-up-grafana-tempo" },
	loki: { page: PAGES.datasource, anchor: "set-up-grafana-loki" },
	prometheus: { page: PAGES.datasource, anchor: "set-up-prometheus" },
	jaeger: { page: PAGES.datasource, anchor: "add-a-jaeger-connector" },

	// Memory
	claude: { page: PAGES.memory, anchor: "set-up-claude-memory" },
	mem0: { page: PAGES.memory, anchor: "set-up-mem0" },
	memmesh: { page: PAGES.memory, anchor: "set-up-memmesh" },
	zep: { page: PAGES.memory, anchor: "set-up-zep" },
	langgraph: { page: PAGES.memory, anchor: "set-up-langgraph" },

	// Scanner and inspection
	trustabl: { page: PAGES.scanner, anchor: "add-a-trustabl-scanner" },
	"builtin-inspection": { page: PAGES.detectors, anchor: "built-in-detector" },

	// Documents
	sharepoint: {
		page: PAGES.documents,
		anchor: "sharepoint",
		fields: { clientSecret: "sharepoint-permissions" },
	},
	onedrive: {
		page: PAGES.documents,
		anchor: "onedrive",
		fields: { clientSecret: "onedrive-permissions", oneDriveUsers: "onedrive-permissions" },
	},
	onenote: {
		page: PAGES.documents,
		anchor: "onenote",
		fields: { clientSecret: "onenote-delegated-sign-in" },
	},
	google_drive: {
		page: PAGES.documents,
		anchor: "google-drive",
		fields: { serviceAccountJson: "google-drive-service-account", subject: "google-drive-service-account" },
	},

	// Identity and devices
	entra_id: {
		page: PAGES.identity,
		anchor: "microsoft-entra-id",
		fields: {
			tenantId: "entra-id-tenant-and-client-ids",
			clientId: "entra-id-tenant-and-client-ids",
			includeIntune: "entra-id-intune-permission",
			clientSecret: "entra-id-client-secret",
		},
	},
	okta: { page: PAGES.identity, anchor: "okta", fields: { apiToken: "okta-api-token" } },
	google_workspace: {
		page: PAGES.identity,
		anchor: "google-workspace",
		fields: {
			adminEmail: "google-workspace-domain-wide-delegation",
			serviceAccountJson: "google-workspace-domain-wide-delegation",
		},
	},
	defender_endpoint: {
		page: PAGES.identity,
		anchor: "microsoft-defender-for-endpoint",
		fields: { clientSecret: "defender-api-permissions" },
	},
	crowdstrike: {
		page: PAGES.identity,
		anchor: "crowdstrike-falcon",
		fields: { clientId: "crowdstrike-api-client", clientSecret: "crowdstrike-api-client" },
	},
	sentinelone: { page: PAGES.identity, anchor: "sentinelone", fields: { apiToken: "sentinelone-service-user" } },
	jamf: {
		page: PAGES.identity,
		anchor: "jamf-pro",
		fields: { clientId: "jamf-api-client", clientSecret: "jamf-api-client" },
	},
	kandji: { page: PAGES.identity, anchor: "kandji", fields: { apiToken: "kandji-api-token" } },
	rapid7_insightvm: { page: PAGES.identity, anchor: "rapid7-insightvm", fields: { apiKey: "rapid7-api-key" } },
	datadog: { page: PAGES.identity, anchor: "datadog", fields: { appKey: "datadog-application-key" } },

	// AI spend and cloud costs
	// SHIELD: cost per end customer.
	base316_billing: { page: PAGES.base316, anchor: "set-up-base316", fields: { secretKey: "base316-secret-key" } },
	openai_costs: { page: PAGES.spend, anchor: "openai-api-costs", fields: { adminKey: "openai-admin-key" } },
	anthropic_costs: { page: PAGES.spend, anchor: "anthropic-api-costs", fields: { adminKey: "anthropic-admin-key" } },
	claude_enterprise: {
		page: PAGES.spend,
		anchor: "claude-enterprise-spend-limits-and-costs",
		fields: { adminKey: "claude-enterprise-admin-key", analyticsKey: "claude-enterprise-analytics-key" },
	},
	litellm_budgets: { page: PAGES.spend, anchor: "litellm-budgets", fields: { adminKey: "litellm-admin-key" } },
	openrouter: { page: PAGES.spend, anchor: "openrouter-key-limits", fields: { managementKey: "openrouter-management-key" } },
	github_copilot: { page: PAGES.spend, anchor: "github-copilot", fields: { token: "github-copilot-token" } },
	cursor: { page: PAGES.spend, anchor: "cursor", fields: { apiKey: "cursor-admin-api-key" } },
	chatgpt_enterprise: {
		page: PAGES.spend,
		anchor: "chatgpt-enterprise",
		fields: { apiKey: "chatgpt-enterprise-compliance-api-key" },
	},
	m365_copilot: {
		page: PAGES.m365Copilot,
		anchor: "set-up-microsoft-365-copilot",
		fields: {
			tenantId: "register-the-app",
			clientId: "register-the-app",
			clientSecret: "create-a-client-secret",
			seatPrice: "seat-price",
			usageReports: "usage-by-app",
			auditEvents: "interactions-from-the-audit-log",
			interactionHistory: "interaction-history",
			interactionContent: "prompt-and-response-text",
		},
	},
	azure_openai: {
		page: PAGES.spend,
		anchor: "azure-openai",
		fields: { subscriptions: "azure-openai-app-registration-and-role" },
	},
	aws_bedrock: {
		page: PAGES.spend,
		anchor: "amazon-bedrock",
		fields: { accessKeyId: "amazon-bedrock-iam-policy" },
	},
	aws_costs: {
		page: PAGES.spend,
		anchor: "aws-cost-explorer",
		fields: { accessKeyId: "aws-iam-policy", tagKey: "aws-cost-allocation-tag" },
	},
	azure_costs: {
		page: PAGES.spend,
		anchor: "azure-cost-management",
		fields: { subscriptions: "azure-app-registration-and-role" },
	},
	gcp_costs: {
		page: PAGES.spend,
		anchor: "google-cloud-billing-export",
		fields: { billingTable: "google-cloud-billing-export-table", serviceAccountJson: "google-cloud-service-account" },
	},
};

export const connectorSetupGuide = (type: string | null | undefined): ConnectorSetupGuide | undefined =>
	type ? CONNECTOR_SETUP_GUIDES[type] : undefined;

/** The connector's setup guide on the docs site, at its section. */
export function connectorSetupGuideUrl(type: string | null | undefined): string | undefined {
	const guide = connectorSetupGuide(type);
	return guide ? docsPageUrl(guide.page, guide.anchor) : undefined;
}

/** The step that explains one form field, when the guide has one. */
export function connectorFieldHelpUrl(type: string | null | undefined, fieldKey: string): string | undefined {
	const guide = connectorSetupGuide(type);
	const anchor = guide?.fields?.[fieldKey];
	return guide && anchor ? docsPageUrl(guide.page, anchor) : undefined;
}
