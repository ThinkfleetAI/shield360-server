import getMessage from "@/constants/messages";
import { crawlerOf, isAiMarker, type CrawlerBadgeData, type CrawlerInfo, type CrawlerMarker } from "@/lib/security/crawlers/catalog";

// SHIELD: crawler handling — what a crawler badge says, everywhere (the live
// map, its replay and drill-down, AI Defense, "Who's crawling you", Rules):
// "Verified crawler: Googlebot", "Verified AI crawler: GPTBot",
// "Spoofed: claims Googlebot", "Claims Bytespider (not verifiable)".

/** The crawler's display name, falling back to Edge's identity. */
export function crawlerName(name: string): string {
	return crawlerOf(name)?.label ?? (name || getMessage().CRAWL_UNNAMED);
}

export function crawlerMarker(name: string): CrawlerMarker {
	return crawlerOf(name)?.marker ?? "other";
}

/** The badge's sentence. */
export function crawlerLabel(b: CrawlerBadgeData): string {
	const m = getMessage();
	const info: CrawlerInfo | null = crawlerOf(b.name);
	const name = crawlerName(b.name);
	switch (b.state) {
		case "verified":
			return info && isAiMarker(info.marker) ? m.CRAWL_VERIFIED_AI(name) : m.CRAWL_VERIFIED(name);
		case "spoofed":
			return m.CRAWL_SPOOFED(name);
		default:
			return info && info.sources.length === 0 ? m.CRAWL_CLAIMED_UNVERIFIABLE(name) : m.CRAWL_CLAIMED(name);
	}
}
