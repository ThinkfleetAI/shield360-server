/** Where the published docs live; every in-app docs link is built from this. */
export const DOCS_BASE_URL = "https://docs.shield360.ai";

/** A docs page by its path in docs/docs.json (e.g. "latest/shield360/connectors/identity"), optionally at a heading anchor. */
export const docsPageUrl = (page: string, anchor?: string) => `${DOCS_BASE_URL}/${page.replace(/^\/+/, "")}${anchor ? `#${anchor}` : ""}`;

const DOCUMENTATION_LINKS = {
	promptHub: "https://docs.shield360.ai/latest/shield360/prompts-experiments/prompt-hub",
	openground: "https://docs.shield360.ai/latest/shield360/prompts-experiments/openground",
	vault: "https://docs.shield360.ai/latest/shield360/developer-resources/vault",
	multipleDb: "https://docs.shield360.ai/latest/shield360/developer-resources/multiple-db",
	databaseConfig: "https://docs.shield360.ai/latest/shield360/organisation/database-config",
	environments: "https://docs.shield360.ai/latest/shield360/organisation/environments",
	connectors: "https://docs.shield360.ai/latest/shield360/connectors/overview",
	memoryConnectors: "https://docs.shield360.ai/latest/shield360/connectors/memory",
	datasourceConnectors: "https://docs.shield360.ai/latest/shield360/connectors/datasource",
	scannerConnectors: "https://docs.shield360.ai/latest/shield360/connectors/scanner",
	signalRouting: "https://docs.shield360.ai/latest/shield360/organisation/signal-routing",
	telemetrySources: "https://docs.shield360.ai/latest/shield360/organisation/telemetry-sources",
	anonymousTelemetry: "https://docs.shield360.ai/latest/shield360/developer-resources/anonymous-telemetry",
	apiReference: "https://docs.shield360.ai/latest/shield360/developer-resources/api-reference",
	promptHubApiReference: "https://docs.shield360.ai/latest/shield360/developer-resources/api-reference/endpoint/prompt-hub/get",
	vaultApiReference: "https://docs.shield360.ai/latest/shield360/developer-resources/api-reference/endpoint/vault/get",
};

export default DOCUMENTATION_LINKS;