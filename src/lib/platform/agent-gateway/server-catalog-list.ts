// SHIELD: MCP server catalog — the well-known remote MCP servers, with no
// other imports, so the catalog can be read anywhere (verified.ts) without
// pulling in discovery (server-catalog.ts).

export type CatalogServer = {
	id: string;
	name: string;
	/** Tool prefix suggested for the form. */
	slug: string;
	description: string;
	url: string;
	transport: "streamable-http" | "sse";
	/** How to authenticate, in a sentence, for the form's hint. */
	authHint: string;
	docsUrl: string;
};

// Addresses as each provider publishes them. A provider can move its
// endpoint; the form shows the documentation link next to every entry.
export const MCP_SERVER_CATALOG: CatalogServer[] = [
	{
		id: "github",
		name: "GitHub",
		slug: "github",
		description: "Repositories, issues, pull requests and code search.",
		url: "https://api.githubcopilot.com/mcp/",
		transport: "streamable-http",
		authHint: "A GitHub personal access token as Authorization: Bearer, or per-person OAuth with a GitHub OAuth app.",
		docsUrl: "https://github.com/github/github-mcp-server",
	},
	{
		id: "atlassian",
		name: "Atlassian (Jira and Confluence)",
		slug: "atlassian",
		description: "Jira issues and Confluence pages.",
		url: "https://mcp.atlassian.com/v1/sse",
		transport: "sse",
		authHint: "Atlassian signs in with OAuth; see the provider's documentation for the options your site allows.",
		docsUrl: "https://support.atlassian.com/rovo/docs/getting-started-with-the-atlassian-remote-mcp-server/",
	},
	{
		id: "linear",
		name: "Linear",
		slug: "linear",
		description: "Issues, projects and cycles.",
		url: "https://mcp.linear.app/mcp",
		transport: "streamable-http",
		authHint: "A Linear API key as Authorization: Bearer, or OAuth.",
		docsUrl: "https://linear.app/docs/mcp",
	},
	{
		id: "notion",
		name: "Notion",
		slug: "notion",
		description: "Pages, databases and search.",
		url: "https://mcp.notion.com/mcp",
		transport: "streamable-http",
		authHint: "Notion signs in with OAuth; see the provider's documentation.",
		docsUrl: "https://developers.notion.com/docs/mcp",
	},
	{
		id: "sentry",
		name: "Sentry",
		slug: "sentry",
		description: "Errors, issues and releases.",
		url: "https://mcp.sentry.dev/mcp",
		transport: "streamable-http",
		authHint: "Sentry signs in with OAuth; see the provider's documentation.",
		docsUrl: "https://docs.sentry.io/product/sentry-mcp/",
	},
	{
		id: "stripe",
		name: "Stripe",
		slug: "stripe",
		description: "Customers, payments and the Stripe API.",
		url: "https://mcp.stripe.com",
		transport: "streamable-http",
		authHint: "A Stripe restricted API key as Authorization: Bearer. Prefer a restricted key with only what agents need.",
		docsUrl: "https://docs.stripe.com/mcp",
	},
	{
		id: "huggingface",
		name: "Hugging Face",
		slug: "huggingface",
		description: "Models, datasets and Spaces on the Hub.",
		url: "https://huggingface.co/mcp",
		transport: "streamable-http",
		authHint: "A Hugging Face access token as Authorization: Bearer.",
		docsUrl: "https://huggingface.co/settings/mcp",
	},
];
