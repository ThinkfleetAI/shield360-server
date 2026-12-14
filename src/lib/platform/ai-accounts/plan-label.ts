import getMessage from "@/constants/messages";

// SHIELD: AI account identity — a plan as people name it ("Claude Max",
// "ChatGPT Plus", "Cursor Pro") rather than the slug the tool reports
// ("claude_max", "plus", "pro"). Display only: classification reads the slug.

/** The plan's label, or "" when no plan was reported. */
export function planLabel(tool: string, planTier: string): string {
	const m = getMessage();
	const slug = (planTier || "").trim().toLowerCase();
	if (!slug) return "";
	// Claude reports its plans prefixed ("claude_max"); the product already says Claude.
	const bare = tool === "claude-code" ? slug.replace(/^claude_/, "") : slug;
	const tier = m.AI_ACCOUNTS_PLAN_TIERS[bare] ?? bare.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
	return m.AI_ACCOUNTS_PLAN_LABEL(m.AI_ACCOUNTS_PLAN_PRODUCTS[tool] ?? "", tier);
}
