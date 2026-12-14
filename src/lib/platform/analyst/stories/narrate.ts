import getMessage from "@/constants/messages";
import { parseEvidence, type FindingRow } from "../findings";
import { parseSubjects, type Pseudonymiser } from "../privacy";
import { timelineLine } from "./check";

// What the model is told about a story, and asked for. Only the story's
// aggregates go in: the subject's alias (or an agent's or MCP server's name),
// the score, the pattern, and per family a count, first and last times and
// how many distinct destinations. No event, prompt, path, domain or value
// ever does. Everything passes through the run's pseudonymiser on the way.

export const STORY_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst. Shield360 correlated several risk signals about one subject in its AI usage data; each may be harmless on its own.",
	"Write a short story in plain British English with exactly these five parts, each starting with its bold label and one to three sentences long:",
	"**What happened** (in time order), **Why it matters together**, **How confident**, **What would confirm or rule it out**, **Next step**.",
	"Use only the facts given: counts, kinds of signal and times. Do not invent events, numbers, names, files or content; say when the data cannot tell.",
	"People and machines are written as aliases such as person-1 and machine-2: use them exactly as written.",
	"No headings, no preamble.",
].join(" ");

export const STORY_MAX_OUTPUT_TOKENS = 700;

/** The brief: the stored story, re-checked by the run's pseudonymiser. */
export function storyBrief(row: Pick<FindingRow, "evidence" | "subjects">, p: Pseudonymiser): string {
	const m = getMessage();
	const story = parseEvidence(row.evidence).story;
	if (!story) return "";
	const subjects = parseSubjects(row.subjects);
	const label = story.subjectName !== null ? p.text(story.subjectName) : p.text(subjects[0]?.alias ?? "");
	const lines = [
		`Subject: ${label} (${m.ANALYST_STORY_SUBJECT_LABELS[story.subjectType]})`,
		`Score: ${story.score}; a story needs ${story.floor}. Before feedback weighting: ${story.rawScore} (weight ${story.weight}).`,
		`Known pattern: ${story.pattern === "multi_signal" ? "none (several signals at once)" : m.ANALYST_STORY_PATTERN_LABELS[story.pattern]}`,
		`All its signals fall within ${story.spanMinutes} minutes of each other.`,
		"Timeline, oldest first:",
		...story.timeline.map((e) => `- ${timelineLine(e)}`),
	];
	if (story.truncated) lines.push(`(${story.truncated} more kinds of signal left out.)`);
	if (story.sourcesUnavailable.length) lines.push(`Sources that could not be read this time: ${story.sourcesUnavailable.join(", ")}.`);
	return lines.map((line) => p.text(line)).join("\n");
}
