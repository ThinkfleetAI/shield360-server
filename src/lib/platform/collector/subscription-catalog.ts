// The subscriptions an organisation can hold, as the vendors sell them.
//
// A subscription used to be typed in free-hand: a vendor string, a plan
// string, and two comma-separated lists of the tool names and plan values the
// collector reports. Whether usage was then "covered" depended on those lists
// being spelled exactly as the hooks spell them, which nobody entering a
// subscription can be expected to know. This catalog is the spelling. Picking
// a vendor and a plan fills every matching field from here, and a vendor's
// plan covers every tool that vendor sells under it — a ChatGPT seat covers
// Codex and the ChatGPT app, not only the one tool someone remembered to list.
//
// Prices are list prices at the time of writing, per seat per month, and are
// defaults a person can change. A vendor's `tools` are the names usage rows
// carry (`coding_agent.client`, the collector's `tool`); `reportedPlans` are
// the raw plan values the hooks stamp (`cli/internal/collector/entitlement`),
// empty when the tool does not say which plan it is on.

export type CatalogPlan = {
	key: string;
	name: string;
	/** List price per seat per month, or null when the vendor quotes it. */
	seatCostMonthly: number | null;
	/** Plan values as the collector reports them; empty matches any plan of the vendor's tools. */
	reportedPlans: string[];
};

export type CatalogVendor = {
	key: string;
	name: string;
	/** Tool names, as usage rows carry them, that this vendor's plans pay for. */
	tools: string[];
	plans: CatalogPlan[];
};

export const OTHER_VENDOR = "other";

export const SUBSCRIPTION_CATALOG: CatalogVendor[] = [
	{
		key: "anthropic",
		name: "Anthropic",
		tools: ["claude-code", "claude-desktop", "claude"],
		plans: [
			{ key: "claude-pro", name: "Claude Pro", seatCostMonthly: 20, reportedPlans: ["claude_pro"] },
			{ key: "claude-max-5x", name: "Claude Max 5x", seatCostMonthly: 100, reportedPlans: ["claude_max"] },
			{ key: "claude-max-20x", name: "Claude Max 20x", seatCostMonthly: 200, reportedPlans: ["claude_max"] },
			{ key: "claude-team", name: "Claude Team", seatCostMonthly: 30, reportedPlans: [] },
			{ key: "claude-enterprise", name: "Claude Enterprise", seatCostMonthly: null, reportedPlans: [] },
		],
	},
	{
		key: "openai",
		name: "OpenAI",
		tools: ["codex", "chatgpt", "chatgpt-desktop"],
		plans: [
			{ key: "chatgpt-plus", name: "ChatGPT Plus", seatCostMonthly: 20, reportedPlans: ["chatgpt"] },
			{ key: "chatgpt-pro", name: "ChatGPT Pro", seatCostMonthly: 200, reportedPlans: ["chatgpt"] },
			{ key: "chatgpt-business", name: "ChatGPT Business", seatCostMonthly: 30, reportedPlans: ["chatgpt"] },
			{ key: "chatgpt-enterprise", name: "ChatGPT Enterprise", seatCostMonthly: null, reportedPlans: ["chatgpt"] },
		],
	},
	{
		key: "google",
		name: "Google",
		tools: ["gemini", "gemini-cli"],
		plans: [
			{ key: "google-ai-pro", name: "Google AI Pro", seatCostMonthly: 19.99, reportedPlans: [] },
			{ key: "google-ai-ultra", name: "Google AI Ultra", seatCostMonthly: 249.99, reportedPlans: [] },
			{ key: "gemini-workspace", name: "Gemini for Google Workspace", seatCostMonthly: null, reportedPlans: [] },
		],
	},
	{
		key: "github",
		name: "GitHub",
		tools: ["copilot", "copilot-cli", "github-copilot"],
		plans: [
			{ key: "copilot-pro", name: "Copilot Pro", seatCostMonthly: 10, reportedPlans: [] },
			{ key: "copilot-pro-plus", name: "Copilot Pro+", seatCostMonthly: 39, reportedPlans: [] },
			{ key: "copilot-business", name: "Copilot Business", seatCostMonthly: 19, reportedPlans: [] },
			{ key: "copilot-enterprise", name: "Copilot Enterprise", seatCostMonthly: 39, reportedPlans: [] },
		],
	},
	// SHIELD: Microsoft 365 Copilot, at Microsoft's list price per user per month.
	{
		key: "microsoft",
		name: "Microsoft",
		tools: ["m365-copilot", "microsoft-365-copilot"],
		plans: [{ key: "m365-copilot", name: "Microsoft 365 Copilot", seatCostMonthly: 30, reportedPlans: [] }],
	},
	{
		key: "cursor",
		name: "Cursor",
		tools: ["cursor"],
		plans: [
			{ key: "cursor-pro", name: "Cursor Pro", seatCostMonthly: 20, reportedPlans: ["cursor"] },
			{ key: "cursor-pro-plus", name: "Cursor Pro+", seatCostMonthly: 60, reportedPlans: ["cursor"] },
			{ key: "cursor-ultra", name: "Cursor Ultra", seatCostMonthly: 200, reportedPlans: ["cursor"] },
			{ key: "cursor-teams", name: "Cursor Teams", seatCostMonthly: 40, reportedPlans: ["cursor"] },
		],
	},
	{
		key: "codeium",
		name: "Windsurf (Codeium)",
		tools: ["windsurf", "cascade"],
		plans: [
			{ key: "windsurf-pro", name: "Windsurf Pro", seatCostMonthly: 15, reportedPlans: [] },
			{ key: "windsurf-teams", name: "Windsurf Teams", seatCostMonthly: 30, reportedPlans: [] },
		],
	},
];

export function catalogVendor(key: string): CatalogVendor | undefined {
	return SUBSCRIPTION_CATALOG.find((vendor) => vendor.key === key);
}

export function catalogPlan(vendorKey: string, planKey: string): CatalogPlan | undefined {
	return catalogVendor(vendorKey)?.plans.find((plan) => plan.key === planKey);
}

/** What a chosen plan fills into a subscription: the fields that must be spelled the collector's way. */
export function planDefaults(vendorKey: string, planKey: string): {
	name: string;
	plan: string;
	seatCostMonthly: string;
	matchTools: string;
	matchPlans: string;
} | null {
	const vendor = catalogVendor(vendorKey);
	const plan = catalogPlan(vendorKey, planKey);
	if (!vendor || !plan) return null;
	return {
		name: plan.name,
		plan: plan.name,
		seatCostMonthly: plan.seatCostMonthly == null ? "" : String(plan.seatCostMonthly),
		matchTools: vendor.tools.join(","),
		matchPlans: plan.reportedPlans.join(","),
	};
}

/** The catalog plan a saved subscription came from, if its plan name still matches one. */
export function catalogPlanFor(vendorKey: string, planName: string): CatalogPlan | undefined {
	const wanted = planName.trim().toLowerCase();
	return catalogVendor(vendorKey)?.plans.find((plan) => plan.name.toLowerCase() === wanted);
}
