import { redactSecrets } from "../../privacy";
import { costOf, confidenceOf, lowerConfidence, maskAddressesIn, signalsOf, toEvidence } from "./assemble";
import { mitreFor, techniqueRefs } from "./mitre";
import type { StoryRecord } from "./records";
import { isStoryConfidence, isStoryStage, STORY_LIMITS, STORY_STAGES, type AttackStory, type StoryStep } from "./types";

// SHIELD: AI attack story — the model's answer, checked. Pure.
//
// The answer is untrusted. Each step must name a known stage and cite record
// ids from the brief (E1, E2, …); ids that were not in it are ignored, and a
// step left with no real record is dropped — no step rests on evidence the
// model made up. Times and costs come from the cited records, never from the
// model. A technique off the closed list falls back to what the records map
// to, and a confidence is never higher than the records support. Free text is
// clipped, has markup and credentials removed and any address masked.

const STAGE_ORDER = new Map(STORY_STAGES.map((s, i) => [s, i]));

/** The JSON object in an answer, with or without a code fence around it. */
export function extractJson(text: string): unknown {
	const trimmed = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
	const start = trimmed.indexOf("{");
	const end = trimmed.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	try {
		return JSON.parse(trimmed.slice(start, end + 1));
	} catch {
		return null;
	}
}

/** Model text as it may be stored: one line of plain text, clipped, no markup, no credentials, addresses masked. */
export function cleanText(value: unknown, max: number): string {
	if (typeof value !== "string") return "";
	const plain = value
		.replace(/<[^>]*>/g, "")
		.replace(/[*_`#>]/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return maskAddressesIn(redactSecrets(plain)).slice(0, max);
}

export type ValidatedStory = { steps: StoryStep[]; summary: string; dropped: number };

/**
 * The model's steps over the real records, or null when the answer is not a
 * story at all. `ids` maps the brief's ids to the records they stood for.
 */
export function validateStoryAnswer(text: string, ids: Map<string, StoryRecord>, options: { byAddress: boolean; computeRate: Map<string, number> | null }): ValidatedStory | null {
	const parsed = extractJson(text) as { summary?: unknown; steps?: unknown } | null;
	if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.steps)) return null;
	let dropped = 0;
	const steps: Omit<StoryStep, "id">[] = [];
	for (const raw of parsed.steps.slice(0, STORY_LIMITS.steps * 2)) {
		const s = raw as Record<string, unknown> | null;
		if (!s || typeof s !== "object" || !isStoryStage(s.stage)) {
			dropped += 1;
			continue;
		}
		const cited = Array.isArray(s.evidence) ? s.evidence : [];
		const records = Array.from(new Set(cited.filter((id): id is string => typeof id === "string"))).map((id) => ids.get(id.trim())).filter((r): r is StoryRecord => !!r);
		if (!records.length) {
			dropped += 1;
			continue;
		}
		const sorted = [...records].sort((a, b) => a.at.localeCompare(b.at));
		const supported = confidenceOf(sorted, options.byAddress);
		const mitre = techniqueRefs(s.technique) ?? mitreFor(s.stage, signalsOf(sorted));
		const title = cleanText(s.title, STORY_LIMITS.title);
		steps.push({
			stage: s.stage,
			title: title || s.stage,
			narrative: cleanText(s.narrative, STORY_LIMITS.narrative),
			at: sorted[0].at,
			evidence: toEvidence(sorted),
			tactic: mitre.tactic,
			technique: mitre.technique,
			confidence: isStoryConfidence(s.confidence) ? lowerConfidence(s.confidence, supported) : supported,
			cost: costOf(sorted, options.computeRate),
		});
		if (steps.length >= STORY_LIMITS.steps) break;
	}
	steps.sort((a, b) => a.at.localeCompare(b.at) || (STAGE_ORDER.get(a.stage) ?? 0) - (STAGE_ORDER.get(b.stage) ?? 0));
	return { steps: steps.map((s, i) => ({ id: `s${i + 1}`, ...s })), summary: cleanText(parsed.summary, STORY_LIMITS.summary), dropped };
}

/** The draft with the model's steps in place of its own, when any survived; else the draft, with the drop count. */
export function mergeNarrated(draft: AttackStory, validated: ValidatedStory | null): AttackStory {
	if (!validated || !validated.steps.length) return { ...draft, dropped: validated?.dropped ?? 0 };
	return { ...draft, steps: validated.steps, summary: validated.summary || draft.summary, narratedBy: "ai", dropped: validated.dropped };
}
