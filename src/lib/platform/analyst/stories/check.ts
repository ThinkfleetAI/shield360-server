import getMessage from "@/constants/messages";
import type { Pseudonymiser } from "../privacy";
import { ANALYST_DEFAULTS, type FindingConfidence, type FindingSeverity, type StoryEvidence, type StoryEvent, type StorySubjectType } from "../types";
import type { CheckContext, CheckDefinition, CheckHit, CheckWindow } from "../checks/types";
import { gatherStoryRows, type StorySource } from "./gather";
import { buildTimelines, selectCandidates, storyDay, storyFingerprint, type Candidate } from "./score";
import { loadPatternWeights } from "./weights";

// The story pass as one of the analyst's checks, so it is scheduled, leased,
// capped and reconciled like the others (checks/scan.ts): once a day per
// environment, and on "Run checks now".
//
//   load       the window's risk signals from every source (gather.ts), the
//              environment's pattern weights (weights.ts), and the timelines
//              and candidates built from them (score.ts)
//   evaluate   one hit per candidate: the top N subjects above the floor
//
// A story is keyed by its subject, its fingerprint (main pattern and
// families) and the UTC day of its latest event, so tomorrow's pass, reading
// the same events, refreshes the same finding; a new family or a new day of
// activity is a new story. Stories are not resolved by a later pass that no
// longer sees them: they happened. The model's narrative is added after the
// findings are stored (checks/explain.ts); with the analyst off or out of
// budget, the story stands on its timeline and score.

export const STORY_CHECK_ID = "story_pass";

export type StoryData = { candidates: Candidate[]; unavailable: StorySource[]; floor: number };

const settingsOf = (ctx: CheckContext) => ({ ...ANALYST_DEFAULTS, ...(ctx.settings ?? {}) });

export function storyWindow(ctx: CheckContext): CheckWindow {
	const hours = settingsOf(ctx).storyWindowHours;
	return { start: new Date(ctx.now.getTime() - hours * 3_600_000), end: ctx.now };
}

/** What the text calls the subject: an alias for a person or machine, the name otherwise (any name of a person in it aliased). */
export function subjectLabel(type: StorySubjectType, subject: string, p: Pseudonymiser): string {
	const m = getMessage();
	if (type === "person" || type === "machine") return p.alias(type, subject);
	return m.ANALYST_STORY_SUBJECT_NAMED(m.ANALYST_STORY_SUBJECT_LABELS[type], p.text(subject));
}

const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;

export function timelineLine(e: StoryEvent): string {
	const m = getMessage();
	return m.ANALYST_STORY_TIMELINE_LINE(when(e.firstAt), when(e.lastAt), m.ANALYST_STORY_FAMILY_LABELS[e.family], e.count, e.destinations);
}

function grade(c: Candidate, floor: number): { severity: FindingSeverity; confidence: FindingConfidence } {
	const named = c.pattern !== "multi_signal";
	return {
		severity: c.score >= floor * 2 ? "critical" : "warning",
		confidence: named && c.score >= floor * 1.5 ? "high" : named || c.score >= floor * 1.25 ? "medium" : "low",
	};
}

export function storyHit(c: Candidate, data: Pick<StoryData, "unavailable" | "floor">): CheckHit {
	const m = getMessage();
	const fingerprint = storyFingerprint(c);
	const { severity, confidence } = grade(c, data.floor);
	const events = c.events.reduce((sum, e) => sum + e.count, 0);
	return {
		subjectKey: `${c.subjectType}\u0001${c.subject}\u0001${storyDay(c.events)}\u0001${fingerprint}`,
		severity,
		confidence,
		fingerprint,
		counts: [
			{ label: m.ANALYST_STORY_COUNT_SCORE, value: c.score },
			{ label: m.ANALYST_STORY_COUNT_FAMILIES, value: c.events.length },
			{ label: m.ANALYST_STORY_COUNT_EVENTS, value: events },
		],
		links: Array.from(new Set(c.events.map((e) => e.href))).map((href) => ({ label: m.ANALYST_STORY_LINK_LABELS[href] ?? href, href })),
		assumptions: data.unavailable.length ? [m.ANALYST_STORY_SOURCES_UNAVAILABLE(data.unavailable.map((s) => m.ANALYST_STORY_SOURCE_LABELS[s] ?? s).join(", "))] : [],
		render: (p) => {
			const label = subjectLabel(c.subjectType, c.subject, p);
			const story: StoryEvidence = {
				subjectType: c.subjectType,
				subjectName: c.subjectType === "person" || c.subjectType === "machine" ? null : p.text(c.subject),
				score: c.score,
				rawScore: c.rawScore,
				weight: c.weight,
				floor: data.floor,
				pattern: c.pattern,
				patterns: c.patterns,
				spanMinutes: c.spanMinutes,
				timeline: c.events,
				truncated: c.truncated,
				sourcesUnavailable: data.unavailable,
			};
			const summary = [
				c.pattern === "multi_signal" ? m.ANALYST_STORY_INTRO_GENERIC(label, c.events.length) : m.ANALYST_STORY_PATTERN_TEXT[c.pattern].intro(label),
				"",
				m.ANALYST_STORY_SCORE_LINE(c.score, data.floor, c.spanMinutes),
				"",
				`**${m.ANALYST_STORY_TIMELINE_HEADING}**`,
				...c.events.map((e) => `- ${timelineLine(e)}`),
				...(c.truncated ? [`- ${m.ANALYST_STORY_TRUNCATED(c.truncated)}`] : []),
			].join("\n");
			const title = c.pattern === "multi_signal" ? m.ANALYST_STORY_TITLE_GENERIC(label, c.events.length) : m.ANALYST_STORY_PATTERN_TEXT[c.pattern].title(label);
			return { title, summary, evidence: { story } };
		},
	};
}

export const STORY_CHECK: CheckDefinition<StoryData> = {
	id: STORY_CHECK_ID,
	kind: "story",
	severity: "warning",
	windowDays: 1,
	windowOf: storyWindow,
	autoResolve: false,
	links: () => [],
	load: async (ctx, window) => {
		const settings = settingsOf(ctx);
		if (settings.storyTopN <= 0) return { candidates: [], unavailable: [], floor: settings.storyScoreFloor };
		const [gathered, weights] = await Promise.all([gatherStoryRows(ctx.databaseConfigId, window), loadPatternWeights(ctx.databaseConfigId)]);
		const candidates = selectCandidates(buildTimelines(gathered.rows), weights, { topN: settings.storyTopN, floor: settings.storyScoreFloor });
		return { candidates, unavailable: gathered.unavailable, floor: settings.storyScoreFloor };
	},
	evaluate: (data) => data.candidates.map((c) => storyHit(c, data)),
};
