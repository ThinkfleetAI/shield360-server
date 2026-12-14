// SHIELD: AI account identity — the collector event, and taking it out of an
// ingest batch. Kept apart from ingest.ts, which reaches the database and
// ClickHouse, so the ingest route loads that only when a batch carries one.

export const ACCOUNT_IDENTITY_EVENT = "shield360.collector.account_identity";

export type ReportedLike = { name?: unknown; time?: unknown; attrs?: unknown };

/** Account readings, and everything else (which goes on to ClickHouse). */
export function splitAccountIdentity<T extends ReportedLike>(events: T[]): { identity: T[]; rest: T[] } {
	const identity: T[] = [];
	const rest: T[] = [];
	for (const e of events) (e?.name === ACCOUNT_IDENTITY_EVENT ? identity : rest).push(e);
	return { identity, rest };
}
