import prisma from "@/lib/prisma";
import { caseHoldIds, type EdiscoveryActor, type OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { parseCriteria, storedCriteria, type ParsedCriteria } from "@/lib/platform/compliance/ediscovery/criteria";
import { providersFor, searchSources, type Hit, type HitRef, type SearchContext } from "@/lib/platform/compliance/ediscovery/sources";

// SHIELD: eDiscovery — searching a case. A search counts its hits (by source
// and by custodian) and shows a first page of them; nothing is added to a
// review set until a reviewer asks, and then the search's own recorded
// criteria are run again on the server, so what is added is exactly what the
// search found. Every search is recorded with the case.

export const PREVIEW_LIMIT = 50;

/** The holds a search reads: the case's own, narrowed by the criteria. */
export async function searchContext(c: OpenedCase, criteria: { holdIds: string[] }): Promise<SearchContext> {
	const own = await caseHoldIds(c);
	const holdIds = criteria.holdIds.length ? own.filter((h) => criteria.holdIds.includes(h)) : own;
	return { tenantId: c.databaseConfigId, holdIds };
}

export type SearchResult = {
	searchId: string;
	total: number;
	bySource: Record<string, number>;
	byCustodian: { name: string; hits: number }[];
	preview: Hit[];
	holdsSearched: number;
};

export async function runSearch(actor: EdiscoveryActor, c: OpenedCase, criteria: ParsedCriteria): Promise<SearchResult> {
	const ctx = await searchContext(c, criteria);
	const providers = providersFor(criteria);
	const counts = await Promise.all(providers.map((p) => p.count(ctx, criteria)));
	const previews = await Promise.all(providers.map((p) => p.preview(ctx, criteria, PREVIEW_LIMIT)));
	const bySource: Record<string, number> = {};
	const custodians = new Map<string, number>();
	for (const cnt of counts) {
		Object.assign(bySource, cnt.bySource);
		for (const { name, hits } of cnt.byCustodian) custodians.set(name, (custodians.get(name) || 0) + hits);
	}
	const total = Object.values(bySource).reduce((a, b) => a + b, 0);
	const recorded = await prisma.ediscoverySearch.create({
		data: {
			caseId: c.id,
			organisationId: c.organisationId,
			criteria: storedCriteria(criteria),
			hitCount: total,
			countsBySource: bySource,
			runByUserId: actor.userId,
		},
	});
	return {
		searchId: recorded.id,
		total,
		bySource,
		byCustodian: Array.from(custodians, ([name, hits]) => ({ name, hits })).sort((a, b) => b.hits - a.hits),
		preview: previews.flat().sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, PREVIEW_LIMIT),
		holdsSearched: ctx.holdIds.length,
	};
}

/** A recorded search's criteria, read again and checked as if newly sent. */
export function recordedCriteria(stored: unknown): ParsedCriteria | null {
	const [err, criteria] = parseCriteria(stored, searchSources().map((s) => s.id));
	return err ? null : criteria;
}

/** Every hit of a recorded search, by reference, up to `limit`. */
export async function searchHits(c: OpenedCase, criteria: ParsedCriteria, limit: number): Promise<HitRef[]> {
	const ctx = await searchContext(c, criteria);
	const lists = await Promise.all(providersFor(criteria).map((p) => p.keys(ctx, criteria, limit)));
	return lists.flat().slice(0, limit);
}
