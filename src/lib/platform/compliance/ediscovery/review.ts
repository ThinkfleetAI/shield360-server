import prisma from "@/lib/prisma";
import { caseHoldIds, type EdiscoveryActor, type OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { ID_PATTERN } from "@/lib/platform/compliance/ediscovery/criteria";
import { providerOf, type HeldRecord, type HitRef } from "@/lib/platform/compliance/ediscovery/sources";

// SHIELD: eDiscovery — review sets. A review set holds references to held
// records (hold, source, record key), never the records: they are read from
// where they are kept each time a reviewer looks, and a record whose hold has
// been released reads as gone. Reviewers tag items and add notes; the
// counts below are the set's progress.

export const REVIEW_SET_MAX_ITEMS = 50_000;
export const REVIEW_PAGE_MAX = 100;
export const TAG_BATCH_MAX = 500;
const NOTE_MAX = 4000;

export type ReviewError =
	| "name_required"
	| "set_not_found"
	| "search_not_found"
	| "search_unreadable"
	| "case_closed"
	| "set_full"
	| "bad_items"
	| "bad_tag"
	| "conflicting_tags"
	| "nothing_to_change";

export type Progress = { total: number; reviewed: number; byTag: Record<string, number> };

/** How far review has got: items, items reviewed, and items carrying each tag. */
export async function reviewProgress(reviewSetId: string): Promise<Progress> {
	const [total, reviewed, tags] = await Promise.all([
		prisma.ediscoveryReviewItem.count({ where: { reviewSetId } }),
		prisma.ediscoveryReviewItem.count({ where: { reviewSetId, reviewedAt: { not: null } } }),
		prisma.$queryRaw<{ tag: string; n: number }[]>`
			SELECT t AS tag, count(*)::int AS n
			FROM "ediscovery_review_item", unnest("tags") AS t
			WHERE "review_set_id" = ${reviewSetId}
			GROUP BY t`,
	]);
	return { total, reviewed, byTag: Object.fromEntries((tags || []).map((r) => [r.tag, Number(r.n)])) };
}

export async function createReviewSet(actor: EdiscoveryActor, c: OpenedCase, name: unknown): Promise<[ReviewError, null] | [null, { id: string; name: string }]> {
	if (c.status === "closed") return ["case_closed", null];
	const clean = typeof name === "string" ? name.trim().slice(0, 200) : "";
	if (!clean) return ["name_required", null];
	const set = await prisma.ediscoveryReviewSet.create({
		data: { caseId: c.id, organisationId: c.organisationId, name: clean, createdByUserId: actor.userId },
	});
	return [null, set];
}

export async function openReviewSet(c: OpenedCase, setId: unknown) {
	if (typeof setId !== "string" || !ID_PATTERN.test(setId)) return null;
	return prisma.ediscoveryReviewSet.findFirst({ where: { id: setId, caseId: c.id } });
}

export type OpenedReviewSet = NonNullable<Awaited<ReturnType<typeof openReviewSet>>>;

/** Adds hits to a review set; a record already in it is not added twice. */
export async function addHits(c: OpenedCase, set: OpenedReviewSet, hits: HitRef[], searchId: string | null): Promise<[ReviewError, null] | [null, { added: number; total: number; capped: boolean }]> {
	if (c.status === "closed") return ["case_closed", null];
	const current = await prisma.ediscoveryReviewItem.count({ where: { reviewSetId: set.id } });
	const room = REVIEW_SET_MAX_ITEMS - current;
	if (room <= 0) return ["set_full", null];
	const batch = hits.slice(0, room);
	let added = 0;
	for (let i = 0; i < batch.length; i += 1000) {
		const { count } = await prisma.ediscoveryReviewItem.createMany({
			data: batch.slice(i, i + 1000).map((h) => ({
				reviewSetId: set.id,
				organisationId: c.organisationId,
				caseId: c.id,
				holdId: h.holdId,
				source: h.source,
				recordKey: h.recordKey,
				occurredAt: new Date(h.occurredAt),
				searchId,
			})),
			skipDuplicates: true,
		});
		added += count;
	}
	return [null, { added, total: current + added, capped: hits.length > room }];
}

export type ItemFilter = { page: number; pageSize: number; tag?: string; unreviewed?: boolean };

export function parseItemFilter(params: URLSearchParams): ItemFilter {
	const page = Math.max(1, Math.min(10_000, Number.parseInt(params.get("page") || "1", 10) || 1));
	const pageSize = Math.max(1, Math.min(REVIEW_PAGE_MAX, Number.parseInt(params.get("pageSize") || "25", 10) || 25));
	const tag = params.get("tag")?.trim().toLowerCase().slice(0, 40) || undefined;
	return { page, pageSize, tag, unreviewed: params.get("unreviewed") === "1" };
}

/** Reads the records behind review items from their providers, keyed by item id. */
export async function recordsFor(c: OpenedCase, items: { id: string; holdId: string; source: string; recordKey: string; occurredAt: Date }[]): Promise<Map<string, HeldRecord>> {
	const holdIds = await caseHoldIds(c);
	const ctx = { tenantId: c.databaseConfigId, holdIds };
	const byProvider = new Map<string, typeof items>();
	for (const item of items) {
		const provider = providerOf(item.source);
		if (!provider || !holdIds.includes(item.holdId)) continue;
		byProvider.set(provider.id, [...(byProvider.get(provider.id) || []), item]);
	}
	const out = new Map<string, HeldRecord>();
	for (const list of Array.from(byProvider.values())) {
		const provider = providerOf(list[0].source)!;
		const records = await provider.fetch(
			ctx,
			list.map((i) => ({ holdId: i.holdId, source: i.source, recordKey: i.recordKey, occurredAt: i.occurredAt.toISOString() }))
		);
		const byKey = new Map(records.map((r) => [`${r.source}\u0000${r.recordKey}`, r]));
		for (const item of list) {
			const record = byKey.get(`${item.source}\u0000${item.recordKey}`);
			if (record) out.set(item.id, record);
		}
	}
	return out;
}

export async function reviewSetPage(c: OpenedCase, set: OpenedReviewSet, filter: ItemFilter) {
	const where = {
		reviewSetId: set.id,
		...(filter.tag ? { tags: { has: filter.tag } } : {}),
		...(filter.unreviewed ? { reviewedAt: null } : {}),
	};
	const [matching, items, progress] = await Promise.all([
		prisma.ediscoveryReviewItem.count({ where }),
		prisma.ediscoveryReviewItem.findMany({
			where,
			orderBy: [{ occurredAt: "asc" }, { id: "asc" }],
			skip: (filter.page - 1) * filter.pageSize,
			take: filter.pageSize,
		}),
		reviewProgress(set.id),
	]);
	const records = await recordsFor(c, items);
	return {
		reviewSet: set,
		progress,
		matching,
		page: filter.page,
		pageSize: filter.pageSize,
		items: items.map((i) => {
			const r = records.get(i.id);
			return { ...i, userName: r?.userName ?? null, hostName: r?.hostName ?? null, record: r?.record ?? null, missing: !r };
		}),
	};
}

export type ReviewChange = { itemIds: string[]; add: string[]; remove: string[]; note?: string | null };

/** Reads a tagging request; tags must be the case's (built-in or its custom ones). */
export function parseReviewChange(body: unknown, allowedTags: readonly string[]): [ReviewError, null] | [null, ReviewChange] {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const ids = Array.isArray(raw.itemIds) ? Array.from(new Set(raw.itemIds.filter((i): i is string => typeof i === "string"))) : [];
	if (!ids.length || ids.length > TAG_BATCH_MAX || ids.some((i) => !ID_PATTERN.test(i))) return ["bad_items", null];
	const tags = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.map((t) => (typeof t === "string" ? t.trim().toLowerCase() : "")))) : []);
	const add = tags(raw.add);
	const remove = tags(raw.remove);
	if ([...add, ...remove].some((t) => !allowedTags.includes(t))) return ["bad_tag", null];
	if (add.includes("responsive") && add.includes("not_responsive")) return ["conflicting_tags", null];
	if (add.some((t) => remove.includes(t))) return ["conflicting_tags", null];
	let note: string | null | undefined;
	if (raw.note !== undefined) note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim().slice(0, NOTE_MAX) : null;
	if (!add.length && !remove.length && note === undefined) return ["nothing_to_change", null];
	return [null, { itemIds: ids, add, remove, note }];
}

/** The tags an item ends with. Responsive and not responsive exclude each other. */
export function nextTags(current: string[], add: string[], remove: string[]): string[] {
	let tags = current.filter((t) => !remove.includes(t));
	if (add.includes("responsive")) tags = tags.filter((t) => t !== "not_responsive");
	if (add.includes("not_responsive")) tags = tags.filter((t) => t !== "responsive");
	return Array.from(new Set([...tags, ...add]));
}

export async function reviewItems(actor: EdiscoveryActor, c: OpenedCase, set: OpenedReviewSet, change: ReviewChange): Promise<[ReviewError, null] | [null, { updated: number }]> {
	if (c.status === "closed") return ["case_closed", null];
	const items = await prisma.ediscoveryReviewItem.findMany({
		where: { id: { in: change.itemIds }, reviewSetId: set.id },
		select: { id: true, tags: true },
	});
	if (items.length !== change.itemIds.length) return ["bad_items", null];
	const now = new Date();
	await prisma.$transaction(
		items.map((item) =>
			prisma.ediscoveryReviewItem.update({
				where: { id: item.id },
				data: {
					tags: nextTags(item.tags, change.add, change.remove),
					...(change.note !== undefined ? { note: change.note } : {}),
					reviewedByUserId: actor.userId,
					reviewedAt: now,
				},
			})
		)
	);
	return [null, { updated: items.length }];
}
