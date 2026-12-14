// SHIELD: virtual patching — the feed documents kept in Postgres
// (patch_feed_versions). Platform-level: one list for the whole install.

const db = async () => (await import("@/lib/prisma")).default;

/** Older versions kept for the record; anything beyond is removed when a new one is stored. */
export const KEPT_FEED_VERSIONS = 50;

export type StoredFeed = { id: string; version: string; publishedAt: Date; document: string };

/** The newest stored documents, newest first. */
export async function newestFeeds(take = 5): Promise<StoredFeed[]> {
	const prisma = await db();
	return prisma.patchFeedVersion.findMany({
		orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }],
		take,
		select: { id: true, version: true, publishedAt: true, document: true },
	});
}

/** SHIELD: install everything — the newest stored version and when it was published, without the document. */
export async function newestFeedVersion(): Promise<{ version: string; publishedAt: Date } | null> {
	const prisma = await db();
	return prisma.patchFeedVersion.findFirst({
		orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }],
		select: { version: true, publishedAt: true },
	});
}

export async function feedVersionExists(version: string): Promise<boolean> {
	const prisma = await db();
	return (await prisma.patchFeedVersion.count({ where: { version } })) > 0;
}

/** Stores a verified document and trims the history. */
export async function saveFeed(input: { version: string; publishedAt: Date; document: string; source: "publish" | "pull" }): Promise<void> {
	const prisma = await db();
	await prisma.patchFeedVersion.create({ data: input });
	const old = await prisma.patchFeedVersion.findMany({ orderBy: [{ publishedAt: "desc" }, { receivedAt: "desc" }], skip: KEPT_FEED_VERSIONS, select: { id: true } });
	if (old.length) await prisma.patchFeedVersion.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
}
