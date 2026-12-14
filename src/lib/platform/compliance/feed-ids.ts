// SHIELD: unified violations — a feed row's id: "<source>:<event id>", as
// violations-feed.ts builds it. Pure, so code that only reads ids (case
// evidence input) does not load the feed's readers.

export const FEED_ROW_SOURCES = ["guard", "sequence", "injection"] as const;
export type FeedRowSource = (typeof FEED_ROW_SOURCES)[number];

export const FEED_EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

export type FeedRowId = { source: FeedRowSource; eventId: string };

/** "guard:<event id>" → its source and event id; null when it is not a feed row id. */
export function parseFeedRowId(id: unknown): FeedRowId | null {
	if (typeof id !== "string") return null;
	const at = id.indexOf(":");
	if (at < 0) return null;
	const source = id.slice(0, at);
	const eventId = id.slice(at + 1);
	if (!(FEED_ROW_SOURCES as readonly string[]).includes(source) || !FEED_EVENT_ID.test(eventId)) return null;
	return { source: source as FeedRowSource, eventId };
}
