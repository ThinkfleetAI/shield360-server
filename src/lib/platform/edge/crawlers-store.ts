import prisma from "@/lib/prisma";
import { crawlerRangesForPolicy } from "./crawler-ranges";
import { defaultCrawlerSettings, edgeCrawlersPolicy, parseCrawlerSettings, type CrawlerSettings } from "./crawlers";
// SHIELD: crawler rules — the rule set's crawler rules, compiled for Edge.
import { getRuleSet } from "@/lib/security/rules/store";
import { edgeCrawlerRulesOf, type EdgeCrawlerRule } from "@/lib/security/rules/compile";

// SHIELD: crawler handling — the environment's crawler settings (defaults
// until someone saves) and the edgeCrawlers section for its Edge instances.
// Server only.

/** The settings in force: the saved ones, or the defaults. A stored row that no longer parses reads as the defaults. */
export async function getCrawlerSettings(databaseConfigId: string): Promise<{ settings: CrawlerSettings; saved: boolean }> {
	const row = await prisma.edgeCrawlerSettings.findUnique({ where: { databaseConfigId } });
	if (!row) return { settings: defaultCrawlerSettings(), saved: false };
	const parsed = parseCrawlerSettings(row.settings);
	return parsed.ok ? { settings: parsed.settings, saved: true } : { settings: defaultCrawlerSettings(), saved: false };
}

export async function saveCrawlerSettings(databaseConfigId: string, userId: string, settings: CrawlerSettings): Promise<CrawlerSettings> {
	const data = { settings: settings as unknown as object, updatedByUserId: userId };
	await prisma.edgeCrawlerSettings.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
	return (await getCrawlerSettings(databaseConfigId)).settings;
}

/**
 * The edgeCrawlers section for an Edge instance. Throws when the settings
 * cannot be read (the policy route fails and Edge keeps what it had);
 * unreadable ranges leave them out (Edge falls back to reverse DNS).
 */
/**
 * SHIELD: crawler rules — `withRules`: the instance reported crawlers.rules, so
 * the rule set's crawler rules go too. An unreadable rule set throws (the
 * policy route fails and Edge keeps the rules it had).
 */
export async function edgeCrawlersFor(databaseConfigId: string, withRules = false): Promise<Record<string, unknown>> {
	const { settings } = await getCrawlerSettings(databaseConfigId);
	const ranges = await crawlerRangesForPolicy().catch(() => []);
	let rules: EdgeCrawlerRule[] = [];
	if (withRules) {
		const stored = await getRuleSet(databaseConfigId);
		rules = stored.version > 0 ? edgeCrawlerRulesOf(stored.set, stored.appRoutes) : [];
	}
	return edgeCrawlersPolicy(settings, ranges, rules);
}
