// How much of each kind of optional collection is kept, and how the
// organisation's setting and a person's narrowing combine.
//
// Every dimension is an ordered list, least first. The organisation sets a
// level; a person may be given a lower one; what applies to that person is the
// lower of the two. That is the whole rule, and `resolveCollection` is the one
// place it is written: the policy a machine fetches and the filter ingest
// applies both come from it, so they cannot disagree.
//
// There is deliberately no way to express "more than the organisation" for a
// person. An override is checked against the organisation's level when it is
// written (`validateOverride`) and clamped to it again every time it is read,
// so an organisation that lowers its level lowers everyone with it, and one
// that raises its level never lifts a person above what was set for them.

export const BROWSING_ORDER = ["off", "domains", "full"] as const;
export const NETWORK_ORDER = ["off", "connections", "fingerprints"] as const;
export const CONTENT_CAPTURE_ORDER = ["minimal", "metadata_only", "full"] as const;
/** SHIELD: AI software inventory — installed AI apps, runtimes, extensions and MCP servers. */
export const AI_SOFTWARE_ORDER = ["off", "on"] as const;

export type BrowsingLevel = (typeof BROWSING_ORDER)[number];
export type NetworkLevel = (typeof NETWORK_ORDER)[number];
export type ContentCaptureLevel = (typeof CONTENT_CAPTURE_ORDER)[number];
export type AiSoftwareLevel = (typeof AI_SOFTWARE_ORDER)[number];

/** The levels a policy is made of, one per dimension. */
export type CollectionLevels = {
	browsing: BrowsingLevel;
	network: NetworkLevel;
	contentCapture: ContentCaptureLevel;
	aiSoftware: AiSoftwareLevel;
};

/** A person's narrowing: an absent dimension follows the organisation. */
export type CollectionOverrideLevels = Partial<CollectionLevels>;

export type CollectionDimension = keyof CollectionLevels;

export const DIMENSION_ORDER: { [K in CollectionDimension]: readonly CollectionLevels[K][] } = {
	browsing: BROWSING_ORDER,
	network: NETWORK_ORDER,
	contentCapture: CONTENT_CAPTURE_ORDER,
	aiSoftware: AI_SOFTWARE_ORDER,
};

export const COLLECTION_DIMENSIONS = Object.keys(DIMENSION_ORDER) as CollectionDimension[];

export function isLevel<K extends CollectionDimension>(dimension: K, value: unknown): value is CollectionLevels[K] {
	return typeof value === "string" && (DIMENSION_ORDER[dimension] as readonly string[]).includes(value);
}

/** Position of a level in its dimension; anything unknown ranks as the lowest. */
export function rank<K extends CollectionDimension>(dimension: K, level: unknown): number {
	const index = (DIMENSION_ORDER[dimension] as readonly unknown[]).indexOf(level);
	return index < 0 ? 0 : index;
}

/** The lower of two levels in one dimension. Unknown values count as the lowest. */
export function lowerOf<K extends CollectionDimension>(
	dimension: K,
	a: CollectionLevels[K],
	b: CollectionLevels[K] | undefined | null
): CollectionLevels[K] {
	const order = DIMENSION_ORDER[dimension] as readonly CollectionLevels[K][];
	if (b === undefined || b === null) return order[rank(dimension, a)];
	return order[Math.min(rank(dimension, a), rank(dimension, b))];
}

/**
 * What applies: the organisation's levels, lowered by each override given.
 * Pass one person's override for that person; pass several (everyone signed
 * in on a machine) for what a machine-wide collector may do, which is then the
 * strictest of them. With none, it is the organisation's policy.
 */
export function resolveCollection(
	org: CollectionLevels,
	overrides: (CollectionOverrideLevels | null | undefined)[] = []
): CollectionLevels {
	const out: CollectionLevels = {
		// An organisation level this does not recognise counts as the lowest.
		browsing: BROWSING_ORDER[rank("browsing", org.browsing)],
		network: NETWORK_ORDER[rank("network", org.network)],
		contentCapture: CONTENT_CAPTURE_ORDER[rank("contentCapture", org.contentCapture)],
		aiSoftware: AI_SOFTWARE_ORDER[rank("aiSoftware", org.aiSoftware)],
	};
	for (const override of overrides) {
		if (!override) continue;
		out.browsing = lowerOf("browsing", out.browsing, override.browsing);
		out.network = lowerOf("network", out.network, override.network);
		out.contentCapture = lowerOf("contentCapture", out.contentCapture, override.contentCapture);
		out.aiSoftware = lowerOf("aiSoftware", out.aiSoftware, override.aiSoftware);
	}
	return out;
}

/** The levels a person may be set to: the organisation's and everything below it. */
export function allowedLevels<K extends CollectionDimension>(dimension: K, orgLevel: CollectionLevels[K]): CollectionLevels[K][] {
	const order = DIMENSION_ORDER[dimension] as readonly CollectionLevels[K][];
	return order.slice(0, rank(dimension, orgLevel) + 1);
}

export type OverrideValidation =
	| { ok: true; override: CollectionOverrideLevels }
	| { ok: false; reason: "shape" | "raises"; dimension?: CollectionDimension };

/**
 * Checks a requested override. Each dimension is a known level or null/absent
 * (follow the organisation). A level above the organisation's current level is
 * refused rather than quietly lowered, so whoever asked for it learns that it
 * cannot be done.
 */
export function validateOverride(input: unknown, org: CollectionLevels): OverrideValidation {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const override: CollectionOverrideLevels = {};
	for (const dimension of COLLECTION_DIMENSIONS) {
		const value = body[dimension];
		if (value === undefined || value === null) continue;
		if (!isLevel(dimension, value)) return { ok: false, reason: "shape", dimension };
		if (rank(dimension, value) > rank(dimension, org[dimension])) return { ok: false, reason: "raises", dimension };
		(override as Record<string, unknown>)[dimension] = value;
	}
	return { ok: true, override };
}

/**
 * How people are matched: the account name collectors report, case-insensitively.
 * A Windows domain prefix (DOMAIN\user) is dropped, as the collector drops it.
 */
export function personKey(name: unknown): string {
	if (typeof name !== "string") return "";
	const trimmed = name.trim();
	return trimmed.slice(trimmed.lastIndexOf("\\") + 1).toLowerCase();
}

/** Account names are short; anything else is not a person this can be set for. */
export const MAX_PERSON_NAME = 256;
