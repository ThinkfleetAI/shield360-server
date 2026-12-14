import prisma from "@/lib/prisma";
import {
	COLLECTION_DIMENSIONS,
	MAX_PERSON_NAME,
	type CollectionLevels,
	type CollectionOverrideLevels,
	isLevel,
	personKey,
	resolveCollection,
} from "@/lib/platform/collector/collection-levels";
import {
	type CollectorPolicy,
	getCollectorPolicy,
	levelsOf,
	withLevels,
} from "@/lib/platform/collector/policy";
import { lowerOf } from "@/lib/platform/collector/collection-levels";
import { contentPolicyFor } from "@/lib/platform/retention/store";

/**
 * SHIELD: data retention. The organisation's levels with content capture
 * lowered to what the tenant's data retention setting stores: a machine is not
 * asked to send content that would only be dropped. The collection policy's
 * own level is a ceiling under that.
 */
async function retainedLevels(databaseConfigId: string, org: CollectorPolicy): Promise<CollectionLevels> {
	const levels = levelsOf(org);
	const { contentCapture } = await contentPolicyFor(databaseConfigId);
	return { ...levels, contentCapture: lowerOf("contentCapture", levels.contentCapture, contentCapture) };
}

// Per-person narrowing, stored. The rule for combining it with the
// organisation's policy lives in collection-levels.ts; this file only reads and
// writes rows and hands them to that rule.

type OverrideRow = {
	personKey: string;
	personName: string;
	browsingLevel: string | null;
	networkLevel: string | null;
	contentCapture: string | null;
	aiSoftwareLevel?: string | null;
	updatedAt?: Date;
	updatedByUserId?: string | null;
};

export type PersonOverride = {
	personName: string;
	override: CollectionOverrideLevels;
	updatedAt?: string;
};

/**
 * A stored row as an override. A value this does not recognise is read as the
 * dimension's lowest level: a damaged row narrows, it never widens.
 */
export function overrideOf(row: Pick<OverrideRow, "browsingLevel" | "networkLevel" | "contentCapture" | "aiSoftwareLevel">): CollectionOverrideLevels {
	const out: CollectionOverrideLevels = {};
	const stored: Record<keyof CollectionLevels, string | null> = {
		browsing: row.browsingLevel,
		network: row.networkLevel,
		contentCapture: row.contentCapture,
		aiSoftware: row.aiSoftwareLevel ?? null,
	};
	for (const dimension of COLLECTION_DIMENSIONS) {
		const value = stored[dimension];
		if (value === null || value === undefined) continue;
		(out as Record<string, string>)[dimension] = isLevel(dimension, value)
			? value
			: dimension === "contentCapture"
				? "minimal"
				: "off";
	}
	return out;
}

async function rowsFor(databaseConfigId: string, names: string[]): Promise<OverrideRow[]> {
	const keys = Array.from(new Set(names.map(personKey).filter(Boolean)));
	if (!keys.length) return [];
	return prisma.collectionOverride.findMany({
		where: { databaseConfigId, personKey: { in: keys } },
	});
}

/** One person's override, or null when they follow the organisation. */
export async function getPersonOverride(databaseConfigId: string, name: string): Promise<PersonOverride | null> {
	const key = personKey(name);
	if (!key) return null;
	const row = await prisma.collectionOverride.findUnique({
		where: { databaseConfigId_personKey: { databaseConfigId, personKey: key } },
	});
	if (!row) return null;
	return { personName: row.personName, override: overrideOf(row), updatedAt: row.updatedAt.toISOString() };
}

/**
 * Saves one person's override, or removes it when every dimension follows the
 * organisation. The caller has already validated it against the organisation's
 * level (validateOverride); reads clamp it again regardless.
 */
export async function savePersonOverride(
	databaseConfigId: string,
	name: string,
	override: CollectionOverrideLevels,
	userId: string
): Promise<PersonOverride | null> {
	const key = personKey(name);
	if (!key) throw new Error("A person override needs a person.");
	const data = {
		personName: name.trim(),
		browsingLevel: override.browsing ?? null,
		networkLevel: override.network ?? null,
		contentCapture: override.contentCapture ?? null,
		aiSoftwareLevel: override.aiSoftware ?? null,
		updatedByUserId: userId,
	};
	if (data.browsingLevel === null && data.networkLevel === null && data.contentCapture === null && data.aiSoftwareLevel === null) {
		await prisma.collectionOverride.deleteMany({ where: { databaseConfigId, personKey: key } });
		resetCollectionLookupCache(databaseConfigId);
		return null;
	}
	const row = await prisma.collectionOverride.upsert({
		where: { databaseConfigId_personKey: { databaseConfigId, personKey: key } },
		create: { databaseConfigId, personKey: key, ...data },
		update: data,
	});
	resetCollectionLookupCache(databaseConfigId);
	return { personName: row.personName, override: overrideOf(row), updatedAt: row.updatedAt.toISOString() };
}

/** Removes one person's override, so they follow the organisation again. */
export async function clearPersonOverride(databaseConfigId: string, name: string): Promise<void> {
	const key = personKey(name);
	if (!key) return;
	await prisma.collectionOverride.deleteMany({ where: { databaseConfigId, personKey: key } });
	resetCollectionLookupCache(databaseConfigId);
}

export type EffectivePolicy = {
	/** What applies to everyone named together: the strictest of them. */
	policy: CollectorPolicy;
	/** What applies to each person named, by the name as it was given. */
	people: Record<string, CollectionLevels>;
};

/**
 * What a machine may collect, given who is signed in on it. Each person gets
 * the organisation's levels lowered by their own override; the machine as a
 * whole gets the strictest of those, for anything it cannot attribute to one
 * person (the socket table, a shared hook policy file). With nobody named it
 * is the organisation's policy.
 */
export async function effectivePolicyFor(databaseConfigId: string, names: string[]): Promise<EffectivePolicy> {
	const [org, rows] = await Promise.all([getCollectorPolicy(databaseConfigId), rowsFor(databaseConfigId, names)]);
	const orgLevels = await retainedLevels(databaseConfigId, org);
	const byKey = new Map(rows.map((row) => [row.personKey, overrideOf(row)]));
	const people: Record<string, CollectionLevels> = {};
	for (const name of names) {
		if (!personKey(name)) continue;
		people[name] = resolveCollection(orgLevels, [byKey.get(personKey(name))]);
	}
	const strictest = resolveCollection(orgLevels, Array.from(byKey.values()));
	return { policy: withLevels(org, strictest), people };
}

/**
 * The levels that apply to records from one tenant, per person, for ingest to
 * check what arrives against. Reads the policy and overrides once; the lookup
 * it returns is synchronous. Records naming nobody get the organisation's
 * levels; records naming several candidates (an OS account and a git e-mail,
 * say) get the strictest of them.
 */
export async function collectionLookup(
	databaseConfigId: string
): Promise<{ org: CollectionLevels; narrowed: boolean; forPeople: (names: unknown[]) => CollectionLevels }> {
	const [org, rows] = await Promise.all([
		getCollectorPolicy(databaseConfigId),
		prisma.collectionOverride.findMany({ where: { databaseConfigId } }),
	]);
	const orgLevels = await retainedLevels(databaseConfigId, org);
	const byKey = new Map(rows.map((row) => [row.personKey, overrideOf(row)]));
	return {
		org: orgLevels,
		narrowed: byKey.size > 0,
		forPeople: (names) => resolveCollection(orgLevels, names.map((name) => byKey.get(personKey(name)))),
	};
}

type Lookup = Awaited<ReturnType<typeof collectionLookup>>;

/**
 * Ingest runs on every export a machine makes, so the lookup is kept briefly.
 * A narrowing takes effect on ingest within this long; the collector itself
 * picks it up at its next policy fetch.
 */
export const LOOKUP_CACHE_TTL_MS = 30_000;
const lookupCache = new Map<string, { at: number; lookup: Promise<Lookup> }>();

export function collectionLookupCached(databaseConfigId: string, now = Date.now()): Promise<Lookup> {
	const hit = lookupCache.get(databaseConfigId);
	if (hit && now - hit.at < LOOKUP_CACHE_TTL_MS) return hit.lookup;
	const lookup = collectionLookup(databaseConfigId);
	lookupCache.set(databaseConfigId, { at: now, lookup });
	// A failed read is not kept: the next export asks again.
	lookup.catch(() => lookupCache.delete(databaseConfigId));
	return lookup;
}

/** Forget cached lookups: after a change, so this pod applies it at once, and in tests. */
export function resetCollectionLookupCache(databaseConfigId?: string): void {
	if (databaseConfigId) lookupCache.delete(databaseConfigId);
	else lookupCache.clear();
}

/** A machine with more accounts than this is not asking about people. */
const MAX_NAMED_USERS = 64;

/** The people a collector names in `?users=a,b`, deduplicated and bounded. */
export function namedUsers(url: string): string[] {
	let raw: string | null = null;
	try {
		raw = new URL(url).searchParams.get("users");
	} catch {
		return [];
	}
	if (!raw) return [];
	const names = raw
		.split(",")
		.map((name) => name.trim())
		.filter((name) => name && name.length <= MAX_PERSON_NAME);
	return Array.from(new Set(names)).slice(0, MAX_NAMED_USERS);
}
