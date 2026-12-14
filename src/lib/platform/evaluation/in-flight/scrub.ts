import { maskPersonalData, maskText } from "@/lib/platform/retention/sensitive";
import type { Evaluation } from "@/types/evaluation";

// SHIELD: in-flight evaluation — what is kept of a judge's verdict when the
// content it judged is not stored.
//
// The judge is told not to quote (run-evaluation.ts NO_QUOTE_INSTRUCTION),
// but an instruction is not a guarantee, so the explanation is cleaned here
// before it is written:
//
//   1. anything in quotation marks or backticks is removed;
//   2. any run of RUN_WORDS or more words that also appears in the input is
//      removed, and so is any single long token (an id, a key, a URL) that
//      does;
//   3. secrets are masked, and personal data, as a safety net;
//   4. it is bounded.
//
// The label (classification) is reduced to a snake_case word, the evaluation
// name to a type name, the score to [0, 1] and the verdict to yes/no, so no
// field can carry text the judge was given.

/** Stands in for whatever was removed. Language-neutral on purpose. */
export const REMOVED = "[…]";

/** Words in a row that, appearing in the input too, count as a quotation. */
export const RUN_WORDS = 5;
/** A single token at least this long that appears in the input is removed. */
export const LONG_TOKEN = 16;
export const MAX_EXPLANATION_LENGTH = 500;
const MAX_INPUT_SCAN = 64 * 1024;

const QUOTED = [
	/"[^"\n]{1,2000}"/g,
	/“[^”\n]{1,2000}”/g,
	/«[^»\n]{1,2000}»/g,
	/„[^“”\n]{1,2000}[“”]/g,
	/`[^`]{1,2000}`/g,
	/‘[^’\n]{2,2000}’/g,
];
/** Single quotes only as a pair around words, not an apostrophe. */
const SINGLE_QUOTED = /(^|[\s(:])'[^'\n]{2,2000}'(?=[\s.,;:!?)]|$)/g;

const word = (w: string) => w.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

function wordsOf(text: string): string[] {
	return text
		.slice(0, MAX_INPUT_SCAN)
		.split(/\s+/)
		.map(word)
		.filter(Boolean);
}

/** What the explanation is compared against, prepared once per evaluation. */
export type InputIndex = { runs: Set<string>; text: string };

export function indexInputs(inputs: string[]): InputIndex {
	const runs = new Set<string>();
	const texts: string[] = [];
	for (const input of inputs) {
		if (typeof input !== "string" || !input) continue;
		const words = wordsOf(input);
		for (let i = 0; i + RUN_WORDS <= words.length; i += 1) runs.add(words.slice(i, i + RUN_WORDS).join(" "));
		texts.push(input.slice(0, MAX_INPUT_SCAN).toLowerCase());
	}
	return { runs, text: texts.join("\n") };
}

function removeQuoted(text: string): string {
	let out = text;
	for (const pattern of QUOTED) out = out.replace(pattern, REMOVED);
	return out.replace(SINGLE_QUOTED, (_match, lead: string) => `${lead}${REMOVED}`);
}

function removeOverlap(text: string, index: InputIndex): string {
	const tokens = text.split(/(\s+)/);
	// Positions of words (odd entries are whitespace).
	const wordAt: number[] = [];
	for (let i = 0; i < tokens.length; i += 2) wordAt.push(i);
	const normal = wordAt.map((i) => word(tokens[i]));
	const drop = new Array<boolean>(wordAt.length).fill(false);
	if (index.runs.size) {
		for (let i = 0; i + RUN_WORDS <= normal.length; i += 1) {
			const run = normal.slice(i, i + RUN_WORDS);
			if (run.some((w) => !w)) continue;
			if (index.runs.has(run.join(" "))) for (let j = i; j < i + RUN_WORDS; j += 1) drop[j] = true;
		}
	}
	for (let k = 0; k < normal.length; k += 1) {
		const raw = tokens[wordAt[k]].replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
		if (raw.length >= LONG_TOKEN && index.text.includes(raw.toLowerCase())) drop[k] = true;
	}
	if (!drop.some(Boolean)) return text;
	const out: string[] = [];
	let removing = false;
	for (let k = 0; k < wordAt.length; k += 1) {
		const ws = k > 0 ? tokens[wordAt[k] - 1] : "";
		if (drop[k]) {
			if (!removing) out.push(ws, REMOVED);
			removing = true;
		} else {
			out.push(ws, tokens[wordAt[k]]);
			removing = false;
		}
	}
	return out.join("");
}

/** An explanation as it may be stored when the content it is about is not. */
export function scrubExplanation(explanation: unknown, index: InputIndex): string {
	if (typeof explanation !== "string" || !explanation) return "";
	let out = removeQuoted(explanation);
	out = removeOverlap(out, index);
	out = maskPersonalData(maskText(out));
	out = out.replace(/(?:\s*\[…\])+/g, (m) => (m.startsWith(" ") ? " " : "") + REMOVED).replace(/\s+/g, " ").trim();
	return out.length > MAX_EXPLANATION_LENGTH ? `${out.slice(0, MAX_EXPLANATION_LENGTH - 1)}…` : out;
}

const LABEL = /^[a-z][a-z0-9_]{0,63}$/;
const TYPE_NAME = /^[\p{L}\p{N} _.-]{1,64}$/u;

/** Every field of a verdict reduced to what cannot carry the input. */
export function scrubEvaluations(results: Evaluation[], index: InputIndex): Evaluation[] {
	return (Array.isArray(results) ? results : []).map((e) => {
		const label = typeof e?.classification === "string" ? e.classification.trim().toLowerCase().replace(/[\s-]+/g, "_") : "";
		const name = typeof e?.evaluation === "string" ? e.evaluation.trim() : "";
		const score = Number(e?.score);
		return {
			evaluation: TYPE_NAME.test(name) ? name : "unknown",
			classification: LABEL.test(label) ? label : "other",
			explanation: scrubExplanation(e?.explanation, index),
			verdict: e?.verdict === "yes" ? "yes" : "no",
			score: Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0,
		} as Evaluation;
	});
}
