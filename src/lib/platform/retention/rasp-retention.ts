// SHIELD: runtime protection retention — how long the RASP tables keep rows.
// Pure: no database, safe to import from client code.
//
// The tenant chooses. The organisation sets each period; an environment may
// keep rows for less, never more, as with every other retention setting:
//
//     effective = min(organisation ?? default, override ?? organisation)
//
// Three periods:
//   events      exploit attempts (shield360_rasp_events)
//   components  the packages each app reported (shield360_rasp_components)
//   snippets    a matched-input snippet, emptied before its event; 30 days is
//               a ceiling the tenant may only shorten, and never longer than
//               the events themselves.
//
// Each row carries its own expiry (expires_at, snippet_expires_at), stamped
// at insert from the setting that applies then; the tables' TTLs act on those
// columns. Shortening a period also shortens rows already written
// (rasp-retention-apply.ts), so a shorter choice takes effect at once.

export const RASP_RETENTION_KINDS = ["events", "components", "snippets"] as const;
export type RaspRetentionKind = (typeof RASP_RETENTION_KINDS)[number];

/** Days kept when nobody chose: the periods the tables were created with. */
export const RASP_RETENTION_DEFAULT_DAYS: Readonly<Record<RaspRetentionKind, number>> = Object.freeze({ events: 400, components: 90, snippets: 30 });

/** The longest each period may be. Snippets: never more than the default. */
export const RASP_RETENTION_MAX_DAYS: Readonly<Record<RaspRetentionKind, number>> = Object.freeze({ events: 3650, components: 3650, snippets: 30 });

/** A choice per period; null keeps the default (organisation) or follows the organisation (environment). */
export type RaspRetention = Record<RaspRetentionKind, number | null>;
/** What applies: whole days per period. */
export type RaspRetentionDays = Record<RaspRetentionKind, number>;

export const NO_RASP_RETENTION: Readonly<RaspRetention> = Object.freeze({ events: null, components: null, snippets: null });

const isDays = (kind: RaspRetentionKind, value: unknown): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= RASP_RETENTION_MAX_DAYS[kind];

/** What the organisation's choice means in days, before any environment narrows it. */
export function organisationRaspDays(organisation: RaspRetention): RaspRetentionDays {
	const events = organisation.events ?? RASP_RETENTION_DEFAULT_DAYS.events;
	const components = organisation.components ?? RASP_RETENTION_DEFAULT_DAYS.components;
	const snippets = Math.min(organisation.snippets ?? RASP_RETENTION_DEFAULT_DAYS.snippets, events);
	return { events, components, snippets };
}

/** The periods that apply to an environment: the organisation's, shortened by its override. */
export function effectiveRaspRetention(organisation: RaspRetention, override?: RaspRetention | null): RaspRetentionDays {
	const org = organisationRaspDays(organisation);
	const o = override || NO_RASP_RETENTION;
	const events = typeof o.events === "number" ? Math.min(org.events, o.events) : org.events;
	const components = typeof o.components === "number" ? Math.min(org.components, o.components) : org.components;
	const snippets = Math.min(typeof o.snippets === "number" ? Math.min(org.snippets, o.snippets) : org.snippets, events);
	return { events, components, snippets };
}

export type RaspRetentionParse = { ok: true; value: RaspRetention } | { ok: false; reason: "shape" | "widens"; kind?: RaspRetentionKind };

/** The organisation's periods from a request: each a whole number of days in range, or null for the default. */
export function parseRaspRetention(input: unknown): RaspRetentionParse {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	const out = { ...NO_RASP_RETENTION } as RaspRetention;
	for (const kind of RASP_RETENTION_KINDS) {
		const value = body[kind];
		if (value === undefined || value === null) continue;
		if (!isDays(kind, value)) return { ok: false, reason: "shape", kind };
		out[kind] = value;
	}
	return { ok: true, value: out };
}

/**
 * An environment's periods from a request, against the organisation's: each
 * null (follow the organisation) or no longer than the organisation keeps. A
 * value equal to the organisation's overrides nothing (null).
 */
export function validateRaspRetentionOverride(input: unknown, organisation: RaspRetention): RaspRetentionParse {
	const parsed = parseRaspRetention(input);
	if (!parsed.ok) return parsed;
	const org = organisationRaspDays(organisation);
	const out = { ...NO_RASP_RETENTION } as RaspRetention;
	for (const kind of RASP_RETENTION_KINDS) {
		const value = parsed.value[kind];
		if (value === null) continue;
		if (value > org[kind]) return { ok: false, reason: "widens", kind };
		out[kind] = value === org[kind] ? null : value;
	}
	return { ok: true, value: out };
}

/** Stored columns as a choice: anything but a valid whole number of days reads as unset. */
export function raspRetentionFromRow(row: { raspEventsDays?: unknown; raspComponentsDays?: unknown; raspSnippetsDays?: unknown } | null | undefined): RaspRetention {
	return {
		events: isDays("events", row?.raspEventsDays) ? (row!.raspEventsDays as number) : null,
		components: isDays("components", row?.raspComponentsDays) ? (row!.raspComponentsDays as number) : null,
		snippets: isDays("snippets", row?.raspSnippetsDays) ? (row!.raspSnippetsDays as number) : null,
	};
}

/** The choice as the columns that store it. */
export function raspRetentionColumns(value: RaspRetention) {
	return { raspEventsDays: value.events, raspComponentsDays: value.components, raspSnippetsDays: value.snippets };
}

/** Whether a stored row chooses any RASP period (an override row must then be kept). */
export function choosesRaspRetention(row: { raspEventsDays?: unknown; raspComponentsDays?: unknown; raspSnippetsDays?: unknown } | null | undefined): boolean {
	const value = raspRetentionFromRow(row);
	return RASP_RETENTION_KINDS.some((kind) => value[kind] !== null);
}

/** The periods a change shortens, with the new length: rows older than it are removed or emptied. */
export function shortenedRaspPeriods(before: RaspRetentionDays, after: RaspRetentionDays): Partial<RaspRetentionDays> {
	const out: Partial<RaspRetentionDays> = {};
	for (const kind of RASP_RETENTION_KINDS) if (after[kind] < before[kind]) out[kind] = after[kind];
	return out;
}
