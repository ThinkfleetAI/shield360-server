import type { CrawlerBadgeData } from "@/lib/security/crawlers/catalog";

// SHIELD: crawler handling — where a crawler opens: "Who's crawling you" on
// the AI Defense page, narrowed to that crawler and verification, with its
// raw requests.

export const CRAWLERS_ANCHOR = "crawlers";
export const CRAWLERS_PATH = `/security/ai-defense#${CRAWLERS_ANCHOR}`;

export function crawlerRequestsHref(b: Pick<CrawlerBadgeData, "name" | "state">, blocked = false): string {
	const params = new URLSearchParams();
	if (b.name) params.set("crawler", b.name);
	params.set("state", b.state);
	if (blocked) params.set("blocked", "1");
	return `/security/ai-defense?${params.toString()}#${CRAWLERS_ANCHOR}`;
}
