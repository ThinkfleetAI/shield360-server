// SHIELD: investigation detail pages — the Timeline tab: everything the
// system and people did about a record (status changes, assignments,
// actions, notes, automated steps, notifications, template edits), newest
// first, filterable by what it was and who did it.
//
// Sources add entries without a schema change: `category` says what kind of
// step it is, `actor.type` who took it. "message" is reserved for
// conversations on a record (for example customer and SOC threads on a
// managed finding); the tab shows and filters them like any other entry.
//
// Pure and client-safe.

export const TIMELINE_CATEGORIES = ["status", "assignment", "action", "note", "automation", "notification", "edit", "message"] as const;
export type TimelineCategory = (typeof TIMELINE_CATEGORIES)[number];
export const isTimelineCategory = (v: unknown): v is TimelineCategory => typeof v === "string" && (TIMELINE_CATEGORIES as readonly string[]).includes(v);

export const TIMELINE_ACTORS = ["person", "system", "provider", "ai"] as const;
export type TimelineActorType = (typeof TIMELINE_ACTORS)[number];

export type TimelineEntry = {
	/** Unique within the record's timeline; prefix it with the source of the entry. */
	id: string;
	at: string;
	category: TimelineCategory;
	actor: { type: TimelineActorType; name: string | null };
	title: string;
	/** Short extra words: a status note, a comment, the channel notified. */
	detail?: string | null;
	/** Where the step's own record opens, when it has one. */
	href?: string | null;
};

export type TimelineFilter = { categories?: readonly TimelineCategory[]; actors?: readonly TimelineActorType[]; q?: string };

const time = (iso: string) => {
	const t = Date.parse(iso);
	return Number.isNaN(t) ? 0 : t;
};

/** Newest first; entries at the same moment keep the order they were given in. */
export function sortTimeline(entries: readonly TimelineEntry[]): TimelineEntry[] {
	return entries
		.map((entry, index) => ({ entry, index }))
		.sort((a, b) => time(b.entry.at) - time(a.entry.at) || a.index - b.index)
		.map(({ entry }) => entry);
}

/** The entries a filter keeps: any of the categories (all when none), any of the actors, and the search text in the title, detail or actor. */
export function filterTimeline(entries: readonly TimelineEntry[], filter: TimelineFilter): TimelineEntry[] {
	const q = (filter.q ?? "").trim().toLowerCase();
	return entries.filter(
		(e) =>
			(!filter.categories?.length || filter.categories.includes(e.category)) &&
			(!filter.actors?.length || filter.actors.includes(e.actor.type)) &&
			(!q || [e.title, e.detail ?? "", e.actor.name ?? ""].some((text) => text.toLowerCase().includes(q)))
	);
}

/** How many entries of each category, for the filter's counts. */
export function countByCategory(entries: readonly TimelineEntry[]): Record<TimelineCategory, number> {
	const out = Object.fromEntries(TIMELINE_CATEGORIES.map((c) => [c, 0])) as Record<TimelineCategory, number>;
	for (const e of entries) out[e.category] += 1;
	return out;
}

/** Merges timelines from several sources: duplicates (same id) dropped, newest first. */
export function mergeTimelines(...lists: readonly (readonly TimelineEntry[])[]): TimelineEntry[] {
	const seen = new Set<string>();
	const out: TimelineEntry[] = [];
	for (const list of lists) {
		for (const e of list) {
			if (seen.has(e.id)) continue;
			seen.add(e.id);
			out.push(e);
		}
	}
	return sortTimeline(out);
}
