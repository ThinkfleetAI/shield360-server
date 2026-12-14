import type { StoryEvent, StoryFamily, StoryPattern, StorySubjectType } from "../types";

// The story pass's deterministic half: from rows of risk signals, a bounded
// timeline per subject, and a score that says which subjects deserve a story.
// Pure functions, so every rule here is tested on its own.
//
// Scoring
//
//   families     each kind of signal a subject has in the window counts once,
//                for its points (FAMILY_POINTS), however many events it had:
//                twenty blocks are one family, not twenty reasons
//   span         the shortest stretch of time that touches every family; the
//                closer together, the more they belong to one story:
//                within 2 hours ×1.5, within 6 hours ×1.25, else ×1
//   patterns     known risky combinations (PATTERNS) add a bonus when every
//                part is there in the right order
//   feedback     the score is multiplied by the weight of the story's main
//                pattern (the matched pattern with the largest bonus, or
//                "multi_signal"), learned from readers' feedback (weights.ts)
//
// A subject needs at least two families to be a story at all, and the score
// floor (a setting) to be raised; the top N (a setting) above the floor are.

/** One aggregated row from a source: one subject, one family. */
export type StoryRow = {
	subjectType: StorySubjectType;
	subject: string;
	family: StoryFamily;
	count: number;
	/** Epoch milliseconds. */
	firstAt: number;
	lastAt: number;
	destinations: number;
};

export const FAMILY_POINTS: Record<StoryFamily, number> = {
	detection: 2,
	alert: 1,
	tamper: 3,
	guard_blocked: 1,
	sent_anyway: 2,
	unapproved_model: 2,
	injection: 3,
	violation: 2,
	new_mcp_tool: 2,
	file_reads_spike: 2,
	outbound_new_domain: 2,
	permission_bypass: 2,
	collector_silent: 2,
	key_new_machine: 2,
	spend_spike: 2,
	inventory_change: 1,
	gateway_grant: 1,
};

/** Where each family's events are in Shield360. */
export const FAMILY_HREF: Record<StoryFamily, string> = {
	detection: "/rule-engine/detections",
	alert: "/alerts?status=all",
	tamper: "/alerts?status=all",
	guard_blocked: "/compliance/data-protection",
	sent_anyway: "/compliance/data-protection",
	unapproved_model: "/compliance/data-protection",
	injection: "/compliance/prompt-injection",
	violation: "/compliance/policies",
	new_mcp_tool: "/agents",
	file_reads_spike: "/agents",
	outbound_new_domain: "/agents",
	permission_bypass: "/agents",
	collector_silent: "/visibility?tab=fleet",
	key_new_machine: "/visibility/computers",
	spend_spike: "/costs",
	inventory_change: "/compliance/ai-inventory",
	gateway_grant: "/agent-access",
};

export const PATTERN_BONUS: Record<StoryPattern, number> = {
	mcp_exfiltration: 6,
	blind_agent: 5,
	key_misuse: 5,
	careless_data: 4,
	multi_signal: 0,
};

/** Bounds on what a pass holds and scores. */
export const STORY_LIMITS = {
	/** Subjects kept after gathering: those with the most families, then the most events. */
	maxSubjects: 500,
	/** Families kept in one subject's timeline: the highest-scoring. */
	maxEventsPerSubject: 12,
	/** Families a story needs. */
	minFamilies: 2,
} as const;

const HOUR_MS = 3_600_000;
/** blind_agent: the bypass must fall within this long of the silence or the tampering. */
export const BLIND_AGENT_GAP_MS = 2 * HOUR_MS;

export type SubjectTimeline = {
	subjectType: StorySubjectType;
	subject: string;
	/** Oldest first. */
	events: StoryEvent[];
	/** Families left out by the cap. */
	truncated: number;
};

const key = (type: string, subject: string) => `${type}\u0001${subject}`;

/**
 * Rows from every source, aggregated per subject and family into a timeline:
 * counts and destinations added, first and last times widened. Bounded: at
 * most maxSubjects subjects (the most families first), at most
 * maxEventsPerSubject families each (the highest points first), shown oldest
 * first.
 */
export function buildTimelines(rows: StoryRow[], limits: { maxSubjects: number; maxEventsPerSubject: number } = STORY_LIMITS): SubjectTimeline[] {
	const subjects = new Map<string, { subjectType: StorySubjectType; subject: string; families: Map<StoryFamily, StoryRow> }>();
	for (const row of rows) {
		const subject = row.subject.trim();
		if (!subject || !Number.isFinite(row.firstAt) || !Number.isFinite(row.lastAt) || row.count <= 0) continue;
		const k = key(row.subjectType, subject.toLowerCase());
		let entry = subjects.get(k);
		if (!entry) {
			entry = { subjectType: row.subjectType, subject, families: new Map() };
			subjects.set(k, entry);
		}
		const prior = entry.families.get(row.family);
		entry.families.set(
			row.family,
			prior
				? {
						...prior,
						count: prior.count + row.count,
						firstAt: Math.min(prior.firstAt, row.firstAt),
						lastAt: Math.max(prior.lastAt, row.lastAt),
						destinations: prior.destinations + row.destinations,
					}
				: { ...row, subject }
		);
	}
	const total = (e: { families: Map<StoryFamily, StoryRow> }) => Array.from(e.families.values()).reduce((sum, r) => sum + r.count, 0);
	return Array.from(subjects.values())
		.sort((a, b) => b.families.size - a.families.size || total(b) - total(a) || a.subject.localeCompare(b.subject))
		.slice(0, limits.maxSubjects)
		.map((entry) => {
			const ranked = Array.from(entry.families.values()).sort((a, b) => FAMILY_POINTS[b.family] - FAMILY_POINTS[a.family] || a.firstAt - b.firstAt);
			const kept = ranked.slice(0, limits.maxEventsPerSubject);
			return {
				subjectType: entry.subjectType,
				subject: entry.subject,
				truncated: ranked.length - kept.length,
				events: kept
					.sort((a, b) => a.firstAt - b.firstAt || a.family.localeCompare(b.family))
					.map((r) => ({
						family: r.family,
						count: r.count,
						firstAt: new Date(r.firstAt).toISOString(),
						lastAt: new Date(r.lastAt).toISOString(),
						destinations: r.destinations,
						href: FAMILY_HREF[r.family],
					})),
			};
		});
}

const ms = (iso: string) => Date.parse(iso);

/** The shortest stretch of time that touches every family's events, in minutes. */
export function spanMinutes(events: StoryEvent[]): number {
	if (events.length < 2) return 0;
	const latestStart = Math.max(...events.map((e) => ms(e.firstAt)));
	const earliestEnd = Math.min(...events.map((e) => ms(e.lastAt)));
	return Math.max(0, Math.round((latestStart - earliestEnd) / 60_000));
}

export function spanFactor(minutes: number): number {
	if (minutes <= 120) return 1.5;
	if (minutes <= 360) return 1.25;
	return 1;
}

/** Two intervals within `gap` of each other. */
const near = (a: StoryEvent, b: StoryEvent, gap: number) => ms(a.firstAt) - gap <= ms(b.lastAt) && ms(b.firstAt) - gap <= ms(a.lastAt);

/**
 * The known risky combinations a timeline completes, each only in the order
 * that makes it risky:
 *
 *   mcp_exfiltration   a new MCP tool, a spike in file reads and outbound calls
 *                      to a domain never seen before, the new tool first seen
 *                      no later than the last outbound call
 *   blind_agent        the collector silent or tampered with, and coding
 *                      agents running with permission prompts bypassed,
 *                      within two hours of each other
 *   careless_data      sensitive data sent anyway after a warning, at least
 *                      twice, and an unapproved model used
 *   key_misuse         a key seen on a machine for the first time, and a
 *                      spend spike that ends after the key appeared
 */
export function matchPatterns(events: StoryEvent[]): StoryPattern[] {
	const by = new Map(events.map((e) => [e.family, e]));
	const out: StoryPattern[] = [];
	const mcp = by.get("new_mcp_tool");
	const reads = by.get("file_reads_spike");
	const outbound = by.get("outbound_new_domain");
	if (mcp && reads && outbound && ms(mcp.firstAt) <= ms(outbound.lastAt)) out.push("mcp_exfiltration");
	const bypass = by.get("permission_bypass");
	const blind = [by.get("collector_silent"), by.get("tamper")].filter((e): e is StoryEvent => !!e);
	if (bypass && blind.some((e) => near(e, bypass, BLIND_AGENT_GAP_MS))) out.push("blind_agent");
	const sent = by.get("sent_anyway");
	if (sent && sent.count >= 2 && by.has("unapproved_model")) out.push("careless_data");
	const key = by.get("key_new_machine");
	const spend = by.get("spend_spike");
	if (key && spend && ms(spend.lastAt) >= ms(key.firstAt)) out.push("key_misuse");
	return out.sort((a, b) => PATTERN_BONUS[b] - PATTERN_BONUS[a] || a.localeCompare(b));
}

export type StoryScore = {
	score: number;
	rawScore: number;
	weight: number;
	pattern: StoryPattern;
	patterns: StoryPattern[];
	spanMinutes: number;
	familyPoints: number;
};

const round = (value: number) => Math.round(value * 100) / 100;

/** A timeline's score, with the feedback weight of its main pattern applied. */
export function scoreTimeline(events: StoryEvent[], weights: ReadonlyMap<string, number> = new Map()): StoryScore {
	const familyPoints = events.reduce((sum, e) => sum + FAMILY_POINTS[e.family], 0);
	const span = spanMinutes(events);
	const patterns = matchPatterns(events);
	const pattern: StoryPattern = patterns[0] ?? "multi_signal";
	const rawScore = familyPoints * spanFactor(span) + patterns.reduce((sum, p) => sum + PATTERN_BONUS[p], 0);
	const weight = weights.get(pattern) ?? 1;
	return { score: round(rawScore * weight), rawScore: round(rawScore), weight, pattern, patterns, spanMinutes: span, familyPoints };
}

export type Candidate = SubjectTimeline & StoryScore;

const TYPE_ORDER: Record<StorySubjectType, number> = { person: 0, machine: 1, agent: 2, mcp_server: 3 };

/** The events exactly, so the same events seen through two subjects are one story. */
const eventsKey = (events: StoryEvent[]) => events.map((e) => `${e.family}|${e.count}|${e.firstAt}|${e.lastAt}`).join(";");

/**
 * The subjects worth a story: two families at least, at or above the floor,
 * the top N by score. When the same events are a story about several
 * subjects — one person on one machine with one agent — it is told once,
 * about the person (then the machine, the agent, the MCP server).
 */
export function selectCandidates(timelines: SubjectTimeline[], weights: ReadonlyMap<string, number>, options: { topN: number; floor: number }): Candidate[] {
	if (options.topN <= 0) return [];
	const seen = new Set<string>();
	return timelines
		.filter((t) => t.events.length >= STORY_LIMITS.minFamilies)
		.map((t) => ({ ...t, ...scoreTimeline(t.events, weights) }))
		.filter((c) => c.score >= options.floor)
		.sort((a, b) => b.score - a.score || TYPE_ORDER[a.subjectType] - TYPE_ORDER[b.subjectType] || a.subject.localeCompare(b.subject))
		.filter((c) => {
			const k = eventsKey(c.events);
			if (seen.has(k)) return false;
			seen.add(k);
			return true;
		})
		.slice(0, options.topN);
}

/** What a story is, stably: its main pattern and its families. A change here is a different story. */
export function storyFingerprint(c: Pick<Candidate, "pattern" | "events">): string {
	return `${c.pattern}:${c.events
		.map((e) => e.family)
		.sort()
		.join(",")}`;
}

/** The UTC day of the story's latest event: the same events seen by tomorrow's pass are the same story. */
export function storyDay(events: StoryEvent[]): string {
	const last = Math.max(...events.map((e) => ms(e.lastAt)));
	return new Date(Number.isFinite(last) ? last : 0).toISOString().slice(0, 10);
}
