// SHIELD: crawler handling — the crawlers Shield360 Edge knows
// (cli/internal/edge/bots.go), their categories and how each is verified,
// and the labels every view uses: "Verified crawler: Googlebot",
// "Verified AI crawler: GPTBot", "Spoofed: claims Googlebot". Pure and
// client-safe. A verified crawler is clean; a crawler that only claims to be
// one by User-Agent and fails verification is spoofed, a strong attacker
// signal, and is colored as a threat.

/** Edge's categories (client_type refinements). */
export const CRAWLER_CATEGORIES = ["search_crawler", "ai_search_assistant", "ai_training_crawler", "verified_bot", "unverified_bot", "fake_crawler"] as const;
export type CrawlerCategory = (typeof CRAWLER_CATEGORIES)[number];
export const isCrawlerCategory = (v: unknown): v is CrawlerCategory => typeof v === "string" && (CRAWLER_CATEGORIES as readonly string[]).includes(v);

/** The small marker a badge carries. */
export type CrawlerMarker = "search" | "ai_training" | "ai_assistant" | "seo" | "other";

/** Logos that exist as open-licensed icons (simple-icons, CC0); the rest use a glyph per marker. */
export type CrawlerLogo = "google" | "apple" | "anthropic" | "perplexity" | "meta" | "baidu" | "duckduckgo" | "huawei" | "semrush" | "bytedance";

/** How Edge verifies a crawler. */
export type CrawlerSource = "ip-ranges" | "reverse-dns" | "asn" | "web-bot-auth";

export type CrawlerInfo = { name: string; label: string; operator: string; marker: CrawlerMarker; sources: CrawlerSource[]; logo?: CrawlerLogo };

const c = (name: string, label: string, operator: string, marker: CrawlerMarker, sources: CrawlerSource[], logo?: CrawlerLogo): CrawlerInfo => ({ name, label, operator, marker, sources, ...(logo ? { logo } : {}) });

/** By Edge's identity (shield360.edge.bot.claim / crawler.name). */
export const CRAWLERS: Readonly<Record<string, CrawlerInfo>> = Object.freeze({
	googlebot: c("googlebot", "Googlebot", "Google", "search", ["ip-ranges", "reverse-dns"], "google"),
	googleother: c("googleother", "GoogleOther", "Google", "ai_training", ["ip-ranges", "reverse-dns"], "google"),
	"google-fetcher": c("google-fetcher", "Google user fetcher", "Google", "ai_assistant", ["ip-ranges"], "google"),
	bingbot: c("bingbot", "Bingbot", "Microsoft", "search", ["ip-ranges", "reverse-dns"]),
	applebot: c("applebot", "Applebot", "Apple", "search", ["ip-ranges", "reverse-dns"], "apple"),
	yandexbot: c("yandexbot", "YandexBot", "Yandex", "search", ["reverse-dns"]),
	baiduspider: c("baiduspider", "Baiduspider", "Baidu", "search", ["reverse-dns"], "baidu"),
	petalbot: c("petalbot", "PetalBot", "Huawei", "search", ["reverse-dns"], "huawei"),
	duckduckbot: c("duckduckbot", "DuckDuckBot", "DuckDuckGo", "search", [], "duckduckgo"),
	"oai-searchbot": c("oai-searchbot", "OAI-SearchBot", "OpenAI", "search", ["ip-ranges"]),
	"oai-adsbot": c("oai-adsbot", "OAI-AdsBot", "OpenAI", "other", ["ip-ranges"]),
	"chatgpt-user": c("chatgpt-user", "ChatGPT-User", "OpenAI", "ai_assistant", ["ip-ranges"]),
	"chatgpt-agent": c("chatgpt-agent", "ChatGPT agent", "OpenAI", "ai_assistant", ["web-bot-auth"]),
	gptbot: c("gptbot", "GPTBot", "OpenAI", "ai_training", ["ip-ranges"]),
	"claude-user": c("claude-user", "Claude-User", "Anthropic", "ai_assistant", ["ip-ranges"], "anthropic"),
	"claude-searchbot": c("claude-searchbot", "Claude-SearchBot", "Anthropic", "search", ["ip-ranges"], "anthropic"),
	claudebot: c("claudebot", "ClaudeBot", "Anthropic", "ai_training", ["ip-ranges"], "anthropic"),
	"perplexity-user": c("perplexity-user", "Perplexity-User", "Perplexity", "ai_assistant", ["ip-ranges"], "perplexity"),
	perplexitybot: c("perplexitybot", "PerplexityBot", "Perplexity", "search", ["ip-ranges"], "perplexity"),
	ccbot: c("ccbot", "CCBot", "Common Crawl", "ai_training", ["ip-ranges", "reverse-dns"]),
	amazonbot: c("amazonbot", "Amazonbot", "Amazon", "ai_training", ["reverse-dns"]),
	"meta-externalfetcher": c("meta-externalfetcher", "meta-externalfetcher", "Meta", "ai_assistant", ["asn"], "meta"),
	"meta-externalagent": c("meta-externalagent", "meta-externalagent", "Meta", "ai_training", ["asn"], "meta"),
	facebookexternalhit: c("facebookexternalhit", "facebookexternalhit", "Meta", "other", ["asn"], "meta"),
	ahrefsbot: c("ahrefsbot", "AhrefsBot", "Ahrefs", "seo", ["reverse-dns"]),
	semrushbot: c("semrushbot", "SemrushBot", "Semrush", "seo", [], "semrush"),
	mj12bot: c("mj12bot", "MJ12bot", "Majestic", "seo", []),
	dotbot: c("dotbot", "DotBot", "Moz", "seo", []),
	bytespider: c("bytespider", "Bytespider", "ByteDance", "ai_training", [], "bytedance"),
});

const SIGNER = /^signed:([a-z0-9.-]{1,253})$/;

/** What a crawler identity is, or null for one Edge does not name. A Web Bot Auth signer is "signed:<host>". */
export function crawlerOf(name: string | null | undefined): CrawlerInfo | null {
	if (!name) return null;
	if (Object.prototype.hasOwnProperty.call(CRAWLERS, name)) return CRAWLERS[name];
	const m = SIGNER.exec(name);
	return m ? c(name, m[1], m[1], "other", ["web-bot-auth"]) : null;
}

/** Verified, spoofed (claimed by User-Agent, failed verification) or only claimed (no source answered, or none exists). */
export type CrawlerState = "verified" | "spoofed" | "claimed";

/** Edge's shield360.edge.bot.result (or client kind) as a badge state. */
export function crawlerState(result: string | null | undefined, kind?: string | null): CrawlerState {
	if (result === "verified" || kind === "crawler") return "verified";
	if (result === "fake" || kind === "fake_crawler") return "spoofed";
	return "claimed";
}

/** A crawler on a client node or row. */
export type CrawlerBadgeData = { name: string; state: CrawlerState };

/** The marker of a category Edge reported, when there is no named crawler. */
export function markerOfCategory(cat: string | null | undefined): CrawlerMarker {
	switch (cat) {
		case "search_crawler":
			return "search";
		case "ai_search_assistant":
			return "ai_assistant";
		case "ai_training_crawler":
			return "ai_training";
	}
	return "other";
}

/** "AI" crawlers are labelled so: "Verified AI crawler: GPTBot". */
export const isAiMarker = (m: CrawlerMarker) => m === "ai_training" || m === "ai_assistant";

/** Edge client kinds that are suspicious on their own. A verified crawler is clean, a spoofed one a threat. */
const SUSPICIOUS_KINDS = new Set(["scanner", "tool", "fake_crawler"]);

/**
 * Whether a client kind (and, from Edges before crawler handling, the bot
 * verification result) is suspicious. "bot" is suspicious unless its claim
 * verified: the old live map painted verified Googlebot suspicious.
 */
export function suspiciousClient(kind: string, botResult?: string | null): boolean {
	if (botResult === "fake") return true;
	if (botResult === "verified" || kind === "crawler") return false;
	return SUSPICIOUS_KINDS.has(kind) || kind === "bot";
}

/** Published IP range sources Shield360 fetches for Edge, by Edge's set name. */
export const CRAWLER_RANGE_SOURCES: readonly { set: string; url: string; operator: string }[] = Object.freeze([
	{ set: "google-googlebot", url: "https://developers.google.com/static/search/apis/ipranges/googlebot.json", operator: "Google" },
	{ set: "google-special", url: "https://developers.google.com/static/search/apis/ipranges/special-crawlers.json", operator: "Google" },
	{ set: "google-user-fetchers", url: "https://developers.google.com/static/search/apis/ipranges/user-triggered-fetchers-google.json", operator: "Google" },
	{ set: "bing", url: "https://www.bing.com/toolbox/bingbot.json", operator: "Microsoft" },
	{ set: "apple", url: "https://search.developer.apple.com/applebot.json", operator: "Apple" },
	{ set: "openai-searchbot", url: "https://openai.com/searchbot.json", operator: "OpenAI" },
	{ set: "openai-adsbot", url: "https://openai.com/adsbot.json", operator: "OpenAI" },
	{ set: "openai-chatgpt-user", url: "https://openai.com/chatgpt-user.json", operator: "OpenAI" },
	{ set: "openai-gptbot", url: "https://openai.com/gptbot.json", operator: "OpenAI" },
	{ set: "anthropic", url: "https://claude.com/crawling/bots.json", operator: "Anthropic" },
	{ set: "perplexitybot", url: "https://www.perplexity.ai/perplexitybot.json", operator: "Perplexity" },
	{ set: "perplexity-user", url: "https://www.perplexity.ai/perplexity-user.json", operator: "Perplexity" },
	{ set: "commoncrawl", url: "https://index.commoncrawl.org/ccbot.json", operator: "Common Crawl" },
]);
