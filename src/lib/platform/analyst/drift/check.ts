import getMessage from "@/constants/messages";
import { parseEvidence, type FindingRow } from "../findings";
import { parseSubjects, type Pseudonymiser } from "../privacy";
import { DRIFT_SUBJECT_TYPES, type DriftEvidence, type DriftSubjectType, type FindingConfidence, type FindingSeverity } from "../types";
import type { CheckDefinition, CheckHit } from "../checks/types";
import { readTraces } from "../stories/gather";
import { DRIFT_THRESHOLD, topMovers, type Mover } from "./distance";
import { driftWeeks, fingerprintQuery, toFingerprints, type DriftWeeks, type Fingerprints } from "./fingerprint";

// Behaviour drift as one of the analyst's checks: weekly (cadenceDays), so a
// daily scan runs it once a week and "Run checks now" whenever asked. Each
// agent, person and MCP server with enough history has its week compared
// with its previous four (distance.ts); the top movers over the threshold
// become findings listing what changed. A finding is keyed by its subject
// and the ISO week, so a second run in the same week refreshes it; it is not
// resolved by a later week that looks normal again — it happened.
//
// Drift is an analyst check rather than a detection rule: a rule asks one
// question of one signal (an aggregate, a sequence, a first sighting) per
// group, while drift compares a whole distribution — eight dimensions at
// once — with the subject's own history. A rise in one metric is already a
// baseline rule.

export const DRIFT_CHECK_ID = "behaviour_drift";
export const MAX_DRIFT_FINDINGS = 10;

export type DriftData = { movers: Mover[]; weeks: DriftWeeks };

/** The ISO week of a date: "2026-W40". */
export function isoWeek(date: Date): string {
	const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
	const day = d.getUTCDay() || 7;
	d.setUTCDate(d.getUTCDate() + 4 - day);
	const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
	const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
	return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function driftSubjectLabel(type: DriftSubjectType, subject: string, p: Pseudonymiser): string {
	const m = getMessage();
	if (type === "person") return p.alias("person", subject);
	return m.ANALYST_STORY_SUBJECT_NAMED(m.ANALYST_STORY_SUBJECT_LABELS[type], p.text(subject));
}

function grade(mover: Mover): { severity: FindingSeverity; confidence: FindingConfidence } {
	return {
		severity: mover.score >= 0.5 ? "warning" : "info",
		confidence: mover.baselineWeeks >= 4 && mover.baseline.calls >= 200 ? "high" : mover.baselineWeeks >= 3 ? "medium" : "low",
	};
}

export function driftHit(mover: Mover, weeks: DriftWeeks): CheckHit {
	const m = getMessage();
	const changed = mover.dimensions.filter((d) => d.changed);
	const { severity, confidence } = grade(mover);
	return {
		subjectKey: `${mover.subjectType}\u0001${mover.subject}\u0001${isoWeek(weeks.end)}`,
		severity,
		confidence,
		fingerprint: changed
			.map((d) => d.key)
			.sort()
			.join(","),
		counts: [
			{ label: m.ANALYST_DRIFT_COUNT_SCORE, value: mover.score },
			{ label: m.ANALYST_DRIFT_COUNT_CHANGED, value: changed.length },
			{ label: m.ANALYST_DRIFT_COUNT_CALLS, value: mover.current.calls },
		],
		links: [{ label: m.ANALYST_DRIFT_LINK_AGENTS, href: "/agents" }],
		assumptions: [m.ANALYST_DRIFT_ASSUMPTION(mover.baselineWeeks)],
		render: (p) => {
			const label = driftSubjectLabel(mover.subjectType, mover.subject, p);
			const drift: DriftEvidence = {
				subjectType: mover.subjectType,
				subjectName: mover.subjectType === "person" ? null : p.text(mover.subject),
				score: mover.score,
				threshold: DRIFT_THRESHOLD,
				baselineWeeks: mover.baselineWeeks,
				week: { start: weeks.currentStart.toISOString(), end: weeks.end.toISOString() },
				dimensions: mover.dimensions,
			};
			return {
				title: m.ANALYST_DRIFT_TITLE(label, changed.map((d) => m.ANALYST_DRIFT_SHORT_LABELS[d.key]).join(", ")),
				summary: [m.ANALYST_DRIFT_INTRO(label, mover.baselineWeeks, mover.score, DRIFT_THRESHOLD), "", ...changed.map((d) => `- ${m.ANALYST_DRIFT_LINE(d)}`)].join("\n"),
				evidence: { drift },
			};
		},
	};
}

export async function loadFingerprints(tenantId: string, weeks: DriftWeeks): Promise<Fingerprints[]> {
	const out: Fingerprints[] = [];
	// One subject type at a time: each query is bounded on its own.
	for (const type of DRIFT_SUBJECT_TYPES) {
		const rows = await readTraces(fingerprintQuery(type, weeks), tenantId);
		out.push(...rows.map((r) => toFingerprints(type, r)));
	}
	return out;
}

export const DRIFT_CHECK: CheckDefinition<DriftData> = {
	id: DRIFT_CHECK_ID,
	kind: "drift",
	severity: "info",
	windowDays: 35,
	windowOf: (ctx) => {
		const weeks = driftWeeks(ctx.now);
		return { start: weeks.baselineStart, end: weeks.end };
	},
	autoResolve: false,
	cadenceDays: 7,
	links: () => [],
	load: async (ctx) => {
		const weeks = driftWeeks(ctx.now);
		return { movers: topMovers(await loadFingerprints(ctx.databaseConfigId, weeks), { max: MAX_DRIFT_FINDINGS }), weeks };
	},
	evaluate: (data) => data.movers.map((mover) => driftHit(mover, data.weeks)),
};

// ------------------------------------------------------- the explanation

export const DRIFT_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst. Shield360 compared one subject's coding-agent behavior this week with its own previous weeks and found it moved.",
	"In three to five sentences of plain British English, say what most likely explains the change and what to check first.",
	"Use only the figures given. Do not invent tools, destinations, numbers or names; say when the data cannot tell.",
	"People are written as aliases such as person-1: use them exactly as written.",
	"No headings, no lists, no preamble.",
].join(" ");

export function driftBrief(row: Pick<FindingRow, "evidence" | "subjects">, p: Pseudonymiser): string {
	const m = getMessage();
	const drift = parseEvidence(row.evidence).drift;
	if (!drift) return "";
	const subjects = parseSubjects(row.subjects);
	const label = drift.subjectName !== null ? p.text(drift.subjectName) : p.text(subjects[0]?.alias ?? "");
	const lines = [
		`Subject: ${label} (${m.ANALYST_STORY_SUBJECT_LABELS[drift.subjectType]})`,
		`This week: ${drift.week.start} to ${drift.week.end}; compared with ${drift.baselineWeeks} earlier active weeks.`,
		`Drift score: ${drift.score} (flagged at ${drift.threshold}).`,
		"What changed:",
		...drift.dimensions.filter((d) => d.changed).map((d) => `- ${m.ANALYST_DRIFT_LINE(d)}`),
		"Unchanged:",
		...drift.dimensions.filter((d) => !d.changed).map((d) => `- ${m.ANALYST_DRIFT_LINE(d)}`),
	];
	return lines.map((line) => p.text(line)).join("\n");
}
