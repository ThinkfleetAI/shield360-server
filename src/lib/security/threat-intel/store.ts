import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import type { Environment } from "@/lib/platform/response-rules/store";
import { failureOf, fetchFeed, type FeedCredential, type Fetcher } from "./fetch";
import { buildIndex, lookupAny, matchObservations, type Hit, type IndexedIndicator, type Observation } from "./match";
import { expiryOf, type FeedInput, type ManualInput, type ParsedIndicator } from "./parse";
// SHIELD: threat intel in Rules — an alert opens the Threat intel tab of Security → Rules.
import { threatIntelHref } from "@/lib/security/rules/view";
import {
	BUILTIN_FEEDS,
	builtinFeed,
	isFeedKind,
	isIndicatorType,
	matchSeverity,
	THREAT_INTEL_ALERT_KIND,
	THREAT_INTEL_LIMITS as L,
	type FeedView,
	type IndicatorType,
	type IndicatorView,
	type MatchField,
	type MatchView,
	type ThreatIntelOverview,
} from "./shared";

// SHIELD: threat intel — storage. Every read and write names the environment
// (databaseConfigId) the route resolved for the caller, so another
// environment's feed, indicator or match is simply not found. A feed's
// credential is encrypted at rest, never returned (only hasCredential) and
// never logged; a fetch failure is stored as a short code.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type FeedRow = NonNullable<Awaited<ReturnType<typeof prisma.threatIntelFeed.findFirst>>>;

export function toFeedView(r: FeedRow): FeedView {
	return {
		id: r.id,
		name: r.name,
		kind: isFeedKind(r.kind) ? r.kind : "txt",
		url: r.kind === "builtin" ? (builtinFeed(r.collection)?.url ?? r.url) : r.url,
		collection: r.collection,
		hasCredential: !!r.credential,
		enabled: r.enabled,
		enforceAtEdge: r.enforceAtEdge,
		defaultConfidence: r.defaultConfidence,
		ttlDays: r.ttlDays,
		refreshMinutes: r.refreshMinutes,
		lastFetchedAt: iso(r.lastFetchedAt),
		lastStatus: r.lastStatus,
		lastError: r.lastError,
		indicatorCount: r.indicatorCount,
		license: r.kind === "builtin" ? (builtinFeed(r.collection)?.license ?? null) : null,
	};
}

export const sealCredential = (c: FeedCredential | null | undefined): string | null => (c && Object.keys(c).length ? encryptValue(JSON.stringify(c)) : null);

export function openCredential(stored: string | null): FeedCredential | null {
	if (!stored) return null;
	try {
		const v = JSON.parse(decryptValue(stored, { logErrors: false })) as unknown;
		if (!v || typeof v !== "object") return null;
		const o = v as Record<string, unknown>;
		const out: FeedCredential = {};
		for (const k of ["username", "password", "apiKey"] as const) if (typeof o[k] === "string") out[k] = o[k] as string;
		return out;
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------- feeds

export async function listFeeds(databaseConfigId: string): Promise<FeedView[]> {
	const rows = await prisma.threatIntelFeed.findMany({ where: { databaseConfigId }, orderBy: { createdAt: "asc" }, take: L.feedsPerEnvironment });
	return rows.map(toFeedView);
}

export async function createFeed(env: Environment, userId: string, input: FeedInput): Promise<FeedView | "full"> {
	const count = await prisma.threatIntelFeed.count({ where: { databaseConfigId: env.databaseConfigId } });
	if (count >= L.feedsPerEnvironment) return "full";
	const row = await prisma.threatIntelFeed.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			name: input.name,
			kind: input.kind,
			url: input.url,
			collection: input.collection,
			credential: sealCredential(input.credential ?? null),
			enabled: input.enabled,
			enforceAtEdge: input.enforceAtEdge,
			defaultConfidence: input.defaultConfidence,
			ttlDays: input.ttlDays,
			refreshMinutes: input.refreshMinutes,
			createdByUserId: userId,
		},
	});
	return toFeedView(row);
}

export async function updateFeed(databaseConfigId: string, id: string, input: FeedInput): Promise<FeedView | null> {
	const existing = await prisma.threatIntelFeed.findFirst({ where: { id, databaseConfigId } });
	if (!existing) return null;
	const moved = existing.url !== input.url || existing.collection !== input.collection || existing.kind !== input.kind;
	const row = await prisma.threatIntelFeed.update({
		where: { id: existing.id },
		data: {
			name: input.name,
			kind: input.kind,
			url: input.url,
			collection: input.collection,
			// A credential is kept unless the body replaces or removes it; a feed moved elsewhere drops it.
			...(input.credential !== undefined ? { credential: sealCredential(input.credential) } : moved ? { credential: null } : {}),
			enabled: input.enabled,
			enforceAtEdge: input.enforceAtEdge,
			defaultConfidence: input.defaultConfidence,
			ttlDays: input.ttlDays,
			refreshMinutes: input.refreshMinutes,
			...(moved ? { cursor: null, lastFetchedAt: null, lastStatus: "never", lastError: null } : {}),
		},
	});
	return toFeedView(row);
}

/** Deletes a feed; its indicators go with it (cascade), and their matches. */
export async function deleteFeed(databaseConfigId: string, id: string): Promise<boolean> {
	const existing = await prisma.threatIntelFeed.findFirst({ where: { id, databaseConfigId }, select: { id: true } });
	if (!existing) return false;
	const ids = await prisma.threatIntelIndicator.findMany({ where: { databaseConfigId, feedId: existing.id }, select: { id: true }, take: L.indicatorsPerFeed });
	await prisma.threatIntelFeed.deleteMany({ where: { id: existing.id, databaseConfigId } });
	for (let i = 0; i < ids.length; i += 5000) {
		await prisma.threatIntelMatch.deleteMany({ where: { databaseConfigId, indicatorId: { in: ids.slice(i, i + 5000).map((r) => r.id) } } });
	}
	return true;
}

// ---------------------------------------------------------------- indicators

const CHUNK = 2000;

/**
 * Upserts a source's indicators in chunks (one statement each): new ones are
 * created, existing ones have their last-seen, expiry, confidence and
 * description refreshed. Returns how many were written.
 */
export async function upsertIndicators(
	databaseConfigId: string,
	source: { feedId: string | null; sourceKey: string; name: string; defaultConfidence: number; ttlDays: number; userId?: string | null },
	indicators: readonly ParsedIndicator[],
	now: Date,
	fixedExpiry?: Date | null
): Promise<number> {
	let written = 0;
	for (let i = 0; i < indicators.length; i += CHUNK) {
		const chunk = indicators.slice(i, i + CHUNK);
		const types = chunk.map((p) => p.type);
		const values = chunk.map((p) => p.value);
		const confidences = chunk.map((p) => p.confidence ?? source.defaultConfidence);
		const descriptions = chunk.map((p) => (p.description ?? "").slice(0, L.description));
		const expires = chunk.map((p) => (fixedExpiry === null ? null : (fixedExpiry ?? expiryOf(p, source.ttlDays, now)).toISOString()));
		written += await prisma.$executeRaw(Prisma.sql`
			INSERT INTO threat_intel_indicators (id, database_config_id, feed_id, source_key, type, value, confidence, source, description, first_seen_at, last_seen_at, expires_at, created_by_user_id)
			SELECT md5(random()::text || clock_timestamp()::text || t.value), ${databaseConfigId}, ${source.feedId}, ${source.sourceKey}, t.type, t.value, t.confidence, ${source.name}, t.description, ${now}, ${now}, t.expires::timestamp(3), ${source.userId ?? null}
			FROM unnest(${types}::text[], ${values}::text[], ${confidences}::int[], ${descriptions}::text[], ${expires}::text[]) AS t(type, value, confidence, description, expires)
			ON CONFLICT (database_config_id, source_key, type, value) DO UPDATE
			SET last_seen_at = EXCLUDED.last_seen_at, expires_at = EXCLUDED.expires_at, confidence = EXCLUDED.confidence, description = EXCLUDED.description`);
	}
	return written;
}

export async function addManualIndicators(databaseConfigId: string, userId: string, input: ManualInput, now = new Date()): Promise<{ added: number } | "full"> {
	const count = await prisma.threatIntelIndicator.count({ where: { databaseConfigId, sourceKey: "manual" } });
	if (count + input.indicators.length > L.manualPerEnvironment) return "full";
	const expiry = input.expiresInDays ? new Date(now.getTime() + input.expiresInDays * DAY_MS) : null;
	const added = await upsertIndicators(
		databaseConfigId,
		{ feedId: null, sourceKey: "manual", name: "manual", defaultConfidence: input.confidence, ttlDays: input.expiresInDays ?? 30, userId },
		input.indicators.map((p) => ({ ...p, confidence: input.confidence, description: input.description })),
		now,
		expiry
	);
	return { added };
}

export async function deleteIndicator(databaseConfigId: string, id: string): Promise<boolean> {
	const r = await prisma.threatIntelIndicator.deleteMany({ where: { id, databaseConfigId } });
	if (r.count) await prisma.threatIntelMatch.deleteMany({ where: { databaseConfigId, indicatorId: id } });
	return r.count > 0;
}

type IndicatorRow = { id: string; type: string; value: string; confidence: number; source: string; description: string; lastSeenAt: Date; expiresAt: Date | null; sourceKey: string };

const toIndicatorView = (r: IndicatorRow): IndicatorView => ({
	id: r.id,
	type: isIndicatorType(r.type) ? r.type : "ip",
	value: r.value,
	confidence: r.confidence,
	source: r.source,
	description: r.description,
	lastSeenAt: r.lastSeenAt.toISOString(),
	expiresAt: iso(r.expiresAt),
	manual: r.sourceKey === "manual",
});

const live = (now: Date) => ({ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });

/** Indicators by a value fragment and type, newest first. */
export async function searchIndicators(
	databaseConfigId: string,
	filters: { q?: string; type?: IndicatorType; source?: "manual" | string; expiring?: boolean; edge?: boolean },
	now = new Date()
): Promise<IndicatorView[]> {
	// SHIELD: drill-down — ?expiring=1: the ones the "expiring soon" tile counts; ?edge=1: the ones on Edge's deny list.
	const edgeValues = filters.edge ? await edgeDenyEntries(databaseConfigId, now) : null;
	const rows = await prisma.threatIntelIndicator.findMany({
		where: {
			databaseConfigId,
			...(filters.expiring ? { expiresAt: { gt: now, lte: new Date(now.getTime() + 3 * DAY_MS) } } : live(now)),
			...(edgeValues ? { value: { in: edgeValues }, type: { in: ["ip", "cidr"] } } : {}),
			...(filters.type ? { type: filters.type } : {}),
			...(filters.q ? { value: { contains: filters.q.toLowerCase().slice(0, 200) } } : {}),
			...(filters.source === "manual" ? { sourceKey: "manual" } : filters.source ? { feedId: filters.source } : {}),
		},
		orderBy: { lastSeenAt: "desc" },
		take: L.indicatorsListed,
	});
	return rows.map(toIndicatorView);
}

/** The environment's live indicators, highest confidence first, as the matcher reads them. */
export async function loadIndicators(databaseConfigId: string, now = new Date(), cap = 250_000): Promise<IndexedIndicator[]> {
	const out: IndexedIndicator[] = [];
	let cursor: string | undefined;
	while (out.length < cap) {
		const rows = await prisma.threatIntelIndicator.findMany({
			where: { databaseConfigId, AND: [live(now), { OR: [{ feedId: null }, { feed: { enabled: true } }] }] },
			select: { id: true, type: true, value: true, confidence: true, source: true },
			orderBy: { id: "asc" },
			take: 10_000,
			...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
		});
		for (const r of rows) if (isIndicatorType(r.type)) out.push({ id: r.id, type: r.type, value: r.value, confidence: r.confidence, source: r.source });
		if (rows.length < 10_000) break;
		cursor = rows[rows.length - 1].id;
	}
	return out;
}

/** What a set of values (an address, a domain…) is known as: the playbooks' enrichment and the lookup route. */
export async function lookupValues(databaseConfigId: string, values: string[], now = new Date()): Promise<{ value: string; matches: IndexedIndicator[] }[]> {
	const wanted = values.map((v) => v.trim()).filter(Boolean).slice(0, 50);
	if (!wanted.length) return [];
	const index = buildIndex(await loadIndicators(databaseConfigId, now));
	return wanted.map((value) => ({ value, matches: lookupAny(index, value) }));
}

// ---------------------------------------------------------------- Edge

/**
 * IP and network indicators of the environment's feeds marked "enforce at
 * Edge", as Edge's deny list receives them: live, at least edgeMinConfidence,
 * never a private, loopback or too-wide range, at most edgeEntries, highest
 * confidence first. Manual indicators never reach Edge by themselves.
 */
export async function edgeDenyEntries(databaseConfigId: string, now = new Date()): Promise<string[]> {
	const feeds = await prisma.threatIntelFeed.findMany({ where: { databaseConfigId, enabled: true, enforceAtEdge: true }, select: { id: true }, take: L.feedsPerEnvironment });
	if (!feeds.length) return [];
	const rows = await prisma.threatIntelIndicator.findMany({
		where: { databaseConfigId, feedId: { in: feeds.map((f) => f.id) }, type: { in: ["ip", "cidr"] }, confidence: { gte: L.edgeMinConfidence }, ...live(now) },
		select: { value: true },
		orderBy: [{ confidence: "desc" }, { lastSeenAt: "desc" }],
		take: L.edgeEntries * 2,
	});
	const out = new Set<string>();
	for (const r of rows) {
		if (out.size >= L.edgeEntries) break;
		if (!blockRefusal(r.value)) out.add(r.value);
	}
	return Array.from(out);
}

/** SHIELD: threat intel in Rules — one feed Edge blocks from, and how many of the deny list's entries are its. */
export type EdgeFeedSummary = { id: string; name: string; entries: number };

/**
 * SHIELD: threat intel in Rules — the feeds marked "enforce at Edge" that are
 * on, each with the addresses and networks of Edge's deny list that came from
 * it, counted exactly as edgeDenyEntries picks them (the same read, order and
 * limits; an entry two feeds share counts for the first). Read-only: it serves
 * the Rules page's rows and changes nothing Edge receives.
 */
export async function edgeFeedSummaries(databaseConfigId: string, now = new Date()): Promise<EdgeFeedSummary[]> {
	const feeds = await prisma.threatIntelFeed.findMany({ where: { databaseConfigId, enabled: true, enforceAtEdge: true }, select: { id: true, name: true }, take: L.feedsPerEnvironment });
	if (!feeds.length) return [];
	const rows = await prisma.threatIntelIndicator.findMany({
		where: { databaseConfigId, feedId: { in: feeds.map((f) => f.id) }, type: { in: ["ip", "cidr"] }, confidence: { gte: L.edgeMinConfidence }, ...live(now) },
		select: { value: true, feedId: true },
		orderBy: [{ confidence: "desc" }, { lastSeenAt: "desc" }],
		take: L.edgeEntries * 2,
	});
	const seen = new Set<string>();
	const counts = new Map<string, number>();
	for (const r of rows) {
		if (seen.size >= L.edgeEntries) break;
		if (seen.has(r.value) || blockRefusal(r.value)) continue;
		seen.add(r.value);
		if (r.feedId) counts.set(r.feedId, (counts.get(r.feedId) ?? 0) + 1);
	}
	return feeds.map((f) => ({ id: f.id, name: f.name, entries: counts.get(f.id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- refresh

export type RefreshOutcome = { status: "ok"; written: number; removed: number; truncated: boolean } | { status: "failed"; code: string } | { status: "busy" };

/**
 * Fetches one feed now (claimed with a lease, so two workers never fetch it
 * at once) and replaces what it contributed. A list feed's indicators not in
 * the new list are removed; a TAXII feed is read incrementally from its cursor.
 */
export async function refreshFeed(databaseConfigId: string, id: string, now = new Date(), fetcher?: Fetcher): Promise<RefreshOutcome> {
	const claimed = await prisma.threatIntelFeed.updateMany({
		where: { id, databaseConfigId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		data: { lockedUntil: new Date(now.getTime() + 5 * 60_000) },
	});
	if (!claimed.count) return { status: "busy" };
	const feed = await prisma.threatIntelFeed.findFirst({ where: { id, databaseConfigId } });
	if (!feed || !isFeedKind(feed.kind)) return { status: "busy" };
	try {
		const result = await fetchFeed({ kind: feed.kind, url: feed.url, collection: feed.collection, credential: openCredential(feed.credential), cursor: feed.cursor }, now, fetcher);
		const written = await upsertIndicators(databaseConfigId, { feedId: feed.id, sourceKey: feed.id, name: feed.name, defaultConfidence: feed.defaultConfidence, ttlDays: feed.ttlDays }, result.indicators, now);
		let removed = 0;
		if (feed.kind !== "taxii") {
			removed = (await prisma.threatIntelIndicator.deleteMany({ where: { databaseConfigId, feedId: feed.id, lastSeenAt: { lt: now } } })).count;
		}
		const indicatorCount = await prisma.threatIntelIndicator.count({ where: { databaseConfigId, feedId: feed.id } });
		await prisma.threatIntelFeed.update({
			where: { id: feed.id },
			data: { lastFetchedAt: now, lastStatus: "ok", lastError: result.truncated ? "truncated" : null, indicatorCount, cursor: result.cursor, lockedUntil: null },
		});
		const { invalidateDelivery } = await import("@/lib/platform/response-rules/delivery-cache");
		if (feed.enforceAtEdge) invalidateDelivery(databaseConfigId);
		return { status: "ok", written, removed, truncated: result.truncated };
	} catch (err) {
		const failure = failureOf(err);
		const code = failure.status ? `${failure.code}_${failure.status}` : failure.code;
		await prisma.threatIntelFeed.update({ where: { id: feed.id }, data: { lastFetchedAt: now, lastStatus: "failed", lastError: code.slice(0, 64), lockedUntil: null } }).catch(() => undefined);
		consoleLog(`Threat intel: feed ${feed.id} refresh failed (${code})`);
		return { status: "failed", code };
	}
}

/** Feeds whose refresh is due, across environments, oldest first. */
export async function dueFeeds(now: Date, take = 10): Promise<{ id: string; databaseConfigId: string }[]> {
	const rows = await prisma.threatIntelFeed.findMany({
		where: { enabled: true, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		select: { id: true, databaseConfigId: true, lastFetchedAt: true, refreshMinutes: true },
		orderBy: { lastFetchedAt: { sort: "asc", nulls: "first" } },
		take: 200,
	});
	return rows.filter((r) => !r.lastFetchedAt || now.getTime() - r.lastFetchedAt.getTime() >= r.refreshMinutes * 60_000).slice(0, take);
}

// ---------------------------------------------------------------- matches

type MatchRow = NonNullable<Awaited<ReturnType<typeof prisma.threatIntelMatch.findFirst>>>;

const toMatchView = (r: MatchRow): MatchView => ({
	id: r.id,
	indicatorId: r.indicatorId,
	type: isIndicatorType(r.type) ? r.type : "ip",
	value: r.value,
	field: r.field as MatchField,
	confidence: r.confidence,
	source: r.source,
	count: r.count,
	firstAt: r.firstAt.toISOString(),
	lastAt: r.lastAt.toISOString(),
});

export async function listMatches(databaseConfigId: string, sinceDays = 7, now = new Date()): Promise<MatchView[]> {
	const rows = await prisma.threatIntelMatch.findMany({
		where: { databaseConfigId, lastAt: { gte: new Date(now.getTime() - sinceDays * DAY_MS) } },
		orderBy: { lastAt: "desc" },
		take: L.matchesListed,
	});
	return rows.map(toMatchView);
}

export type RecordDeps = { emit: (input: import("@/lib/alerts/emit").AlertEventInput) => Promise<unknown> };

/**
 * Saves hits (counts added to each indicator and place's row) and raises one
 * alert per indicator and place at most every alertEveryHours. The alert is a
 * detection (threat_intel.match): it shows in the Alerts inbox, is routed to
 * channels by event rules and triggers playbooks. Its title names the
 * indicator (attacker infrastructure, not a person) and where it was seen.
 */
export async function recordHits(env: Environment, hits: readonly Hit[], now: Date, deps: RecordDeps): Promise<{ saved: number; alerted: number }> {
	const m = getMessage();
	let saved = 0;
	let alerted = 0;
	for (const hit of hits.slice(0, 500)) {
		const where = { databaseConfigId_indicatorId_field: { databaseConfigId: env.databaseConfigId, indicatorId: hit.indicator.id, field: hit.field } };
		const row = await prisma.threatIntelMatch.upsert({
			where,
			create: {
				databaseConfigId: env.databaseConfigId,
				indicatorId: hit.indicator.id,
				type: hit.indicator.type,
				value: hit.indicator.value,
				field: hit.field,
				confidence: hit.indicator.confidence,
				source: hit.indicator.source.slice(0, 120),
				count: hit.count,
				firstAt: hit.lastAt,
				lastAt: hit.lastAt,
			},
			update: { count: { increment: hit.count }, lastAt: hit.lastAt, confidence: hit.indicator.confidence },
		});
		saved++;
		if (row.alertedAt && now.getTime() - row.alertedAt.getTime() < L.alertEveryHours * HOUR_MS) continue;
		const claimed = await prisma.threatIntelMatch.updateMany({
			where: { id: row.id, OR: [{ alertedAt: null }, { alertedAt: { lt: new Date(now.getTime() - L.alertEveryHours * HOUR_MS) } }] },
			data: { alertedAt: now },
		});
		if (!claimed.count) continue;
		alerted++;
		await deps
			.emit({
				organisationId: env.organisationId,
				projectId: env.projectId,
				databaseConfigId: env.databaseConfigId,
				kind: THREAT_INTEL_ALERT_KIND,
				severity: matchSeverity(hit.indicator.confidence),
				title: m.TI_ALERT_TITLE(m.TI_TYPE_LABELS[hit.indicator.type] || hit.indicator.type, hit.indicator.value.slice(0, 120), m.TI_FIELD_LABELS[hit.field] || hit.field).slice(0, 200),
				body: m.TI_ALERT_BODY(hit.indicator.source.slice(0, 120), hit.indicator.confidence, hit.count),
				link: threatIntelHref({ section: "matches" }),
				dedupeKey: `threat_intel:${row.id}:${Math.floor(now.getTime() / (L.alertEveryHours * HOUR_MS))}`,
				attributes: {
					matchId: row.id,
					indicatorType: hit.indicator.type,
					indicator: hit.indicator.value.slice(0, 200),
					field: hit.field,
					confidence: hit.indicator.confidence,
					source: hit.indicator.source.slice(0, 120),
					...(hit.field === "edge_client" ? { clientIp: hit.observed } : hit.field === "edge_network" ? { clientNetwork: hit.observed } : { domain: hit.observed.slice(0, 200) }),
					// SHIELD: threat intel outcome-first — what was involved and whether it was stopped, for "Seen in your traffic".
					...(hit.involved ? { involved: hit.involved.slice(0, 200), involvedKind: hit.involvedKind ?? "app" } : {}),
					...(hit.blocked !== undefined ? { seen: hit.count, blocked: hit.blocked } : {}),
				},
			})
			.catch(() => undefined);
	}
	return { saved, alerted };
}

/** One match pass for an environment: load the index, read the window, match, record. */
export async function matchEnvironment(
	env: Environment,
	now: Date,
	deps: RecordDeps & { observations: (databaseConfigId: string, start: Date, end: Date) => Promise<Observation[]> }
): Promise<{ indicators: number; observations: number; hits: number; alerted: number }> {
	const indicators = await loadIndicators(env.databaseConfigId, now);
	if (!indicators.length) return { indicators: 0, observations: 0, hits: 0, alerted: 0 };
	const observations = await deps.observations(env.databaseConfigId, new Date(now.getTime() - L.matchWindowMinutes * 60_000), now);
	const hits = matchObservations(buildIndex(indicators), observations);
	const { alerted } = hits.length ? await recordHits(env, hits, now, deps) : { alerted: 0 };
	return { indicators: indicators.length, observations: observations.length, hits: hits.length, alerted };
}

/** Expired indicators and old matches are deleted. */
export async function purgeThreatIntel(now = new Date()): Promise<{ indicators: number; matches: number }> {
	const indicators = await prisma.threatIntelIndicator.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - DAY_MS) } } });
	const matches = await prisma.threatIntelMatch.deleteMany({ where: { lastAt: { lt: new Date(now.getTime() - L.retentionDays * DAY_MS) } } });
	return { indicators: indicators.count, matches: matches.count };
}

export async function threatIntelOverview(databaseConfigId: string, canManage: boolean, now = new Date()): Promise<ThreatIntelOverview> {
	const [feeds, indicators, manual, expiringSoon, matches24h, matches, edge] = await Promise.all([
		listFeeds(databaseConfigId),
		prisma.threatIntelIndicator.count({ where: { databaseConfigId, ...live(now) } }),
		prisma.threatIntelIndicator.count({ where: { databaseConfigId, sourceKey: "manual", ...live(now) } }),
		prisma.threatIntelIndicator.count({ where: { databaseConfigId, expiresAt: { gt: now, lte: new Date(now.getTime() + 3 * DAY_MS) } } }),
		prisma.threatIntelMatch.count({ where: { databaseConfigId, lastAt: { gte: new Date(now.getTime() - DAY_MS) } } }),
		listMatches(databaseConfigId, 7, now),
		edgeDenyEntries(databaseConfigId, now),
	]);
	return { feeds, builtins: [...BUILTIN_FEEDS], counts: { indicators, manual, expiringSoon, matches24h, edgeEntries: edge.length }, matches, canManage };
}
