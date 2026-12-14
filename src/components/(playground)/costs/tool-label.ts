import getMessage from "@/constants/messages";

// SHIELD: usage tools and plans as a person would name them. The collector
// reports raw keys ("chatgpt-desktop", plan "team"); tables show the product
// ("ChatGPT desktop · Team plan") and keep the raw key for a tooltip.

/** A reported plan value, title-cased: "team" → "Team", "claude_max" → "Claude Max". */
export function planLabel(plan: string): string {
	const m = getMessage();
	return plan
		.split(/[\s_-]+/)
		.filter(Boolean)
		.map((word) => m.SPEND_REPORT_PLAN_WORDS[word.toLowerCase()] ?? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join(" ");
}

/** A usage tool's product name, with its plan when one was reported. Unknown tools keep their key. */
export function usageToolLabel(tool: string, plan?: string | null): string {
	const m = getMessage();
	const name = m.SPEND_REPORT_TOOL_NAMES[tool.toLowerCase()] ?? tool;
	const tier = plan ? planLabel(plan) : "";
	return tier ? m.SPEND_REPORT_TOOL_WITH_PLAN(name, tier) : name;
}

/** The raw key as the collector reported it, for a tooltip. */
export function usageToolKey(tool: string, plan?: string | null): string {
	return plan ? `${tool} (${plan})` : tool;
}
