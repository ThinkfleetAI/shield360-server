import prisma from "@/lib/prisma";
import { safeFetch } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import { CRAWLER_RANGE_SOURCES } from "@/lib/security/crawlers/catalog";
import { parsePublishedRanges, RANGE_LIMITS, type RangeSetRow } from "./crawlers";

// SHIELD: crawler handling — the operators' published crawler IP ranges
// (Google, Bing, Apple, OpenAI, Anthropic, Perplexity, Common Crawl), fetched
// on a schedule for every Edge: a range set older than 12 hours is fetched
// again when an Edge next reads its policy (stale-while-revalidate: the
// policy never waits on it). One worker claims a refresh by moving
// last_tried_at first, so pods never fetch together. Every fetch goes through
// safeFetch (https, public addresses only, every redirect checked), 1 MiB at
// most; a set that fails or does not parse keeps its last good copy, and the
// reason is a short code. The ranges reach Edge only in its signed policy.

export const RANGE_REFRESH_MS = 12 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;

export type RangeFetcher = (url: string) => Promise<unknown>;
const defaultFetcher: RangeFetcher = (url) => safeFetch(url, { timeoutMs: FETCH_TIMEOUT_MS, maxResponseBytes: RANGE_LIMITS.bytes, headers: { Accept: "application/json", "User-Agent": "Shield360-CrawlerRanges/1.0" } });

let inflight: Promise<void> | null = null;

/** Fetches every source a worker could claim (older than the refresh window). */
export async function refreshCrawlerRanges(now = new Date(), fetcher: RangeFetcher = defaultFetcher): Promise<void> {
	const cutoff = new Date(now.getTime() - RANGE_REFRESH_MS);
	for (const src of CRAWLER_RANGE_SOURCES) {
		// Claim: create the row, or move last_tried_at when it is stale. Whoever moves it fetches.
		const created = await prisma.crawlerRangeSet.create({ data: { set: src.set, lastTriedAt: now } }).then(
			() => true,
			() => false
		);
		if (!created) {
			const claimed = await prisma.crawlerRangeSet.updateMany({ where: { set: src.set, lastTriedAt: { lt: cutoff } }, data: { lastTriedAt: now } });
			if (claimed.count === 0) continue;
		}
		try {
			const parsed = parsePublishedRanges(await fetcher(src.url));
			if (!parsed) {
				await prisma.crawlerRangeSet.update({ where: { set: src.set }, data: { lastError: "unreadable" } });
				continue;
			}
			await prisma.crawlerRangeSet.update({ where: { set: src.set }, data: { prefixes: parsed.prefixes, sourceCreatedAt: parsed.createdAt, fetchedAt: now, lastError: null } });
		} catch (e) {
			const code = e instanceof Error && /ssrf|private|not allowed/i.test(e.name + e.message) ? "blocked_address" : "fetch_failed";
			await prisma.crawlerRangeSet.update({ where: { set: src.set }, data: { lastError: code } }).catch(() => undefined);
		}
	}
}

/** Starts a refresh in the background when one is due; never throws, never waits. */
export function refreshCrawlerRangesSoon(rows: { set: string; lastTriedAt: Date }[], now = new Date()): void {
	const due = CRAWLER_RANGE_SOURCES.some((s) => {
		const r = rows.find((x) => x.set === s.set);
		return !r || now.getTime() - r.lastTriedAt.getTime() > RANGE_REFRESH_MS;
	});
	if (!due || inflight) return;
	inflight = refreshCrawlerRanges(now)
		.catch(() => undefined)
		.finally(() => {
			inflight = null;
		});
}

export type RangeStatus = { set: string; operator: string; prefixes: number; fetchedAt: string | null; error: string | null };

/** The ranges in force for the policy, starting a refresh when one is due. */
export async function crawlerRangesForPolicy(now = new Date()): Promise<RangeSetRow[]> {
	const rows = await prisma.crawlerRangeSet.findMany({ select: { set: true, prefixes: true, fetchedAt: true, lastTriedAt: true } });
	refreshCrawlerRangesSoon(rows, now);
	return rows.map((r) => ({ set: r.set, prefixes: r.prefixes, fetchedAt: r.fetchedAt }));
}

/** What the console shows about each source. */
export async function crawlerRangeStatus(): Promise<RangeStatus[]> {
	const rows = await prisma.crawlerRangeSet.findMany({ select: { set: true, prefixes: true, fetchedAt: true, lastError: true } });
	return CRAWLER_RANGE_SOURCES.map((s) => {
		const r = rows.find((x) => x.set === s.set);
		return { set: s.set, operator: s.operator, prefixes: r?.prefixes.length ?? 0, fetchedAt: r?.fetchedAt?.toISOString() ?? null, error: r?.lastError ?? null };
	});
}
