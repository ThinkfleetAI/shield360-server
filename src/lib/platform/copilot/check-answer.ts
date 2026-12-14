import getMessage from "@/constants/messages";
import { findSensitiveValues } from "@/lib/platform/retention/sensitive";

// SHIELD: Copilot integration — "Check this answer".
//
// A deterministic groundedness check: is each sentence of an AI answer
// supported by the sources given with it? No model is called, so the check
// is fast, free, repeatable and sends the answer nowhere.
//
// Each sentence's content words are looked for in each source; a sentence is
// supported when most of its words appear in one source and every number it
// states appears there too (numbers are where answers most often go wrong).
// Without sources nothing can be verified, and the answer says so. The
// answer is also scanned for sensitive values (kinds only, never the values).
//
// NOTE: the Office add-in (branch feat/office-addin) needs the same check;
// this is the shared server endpoint for both.

export const CHECK_LIMITS = { answer: 20_000, sources: 10, source: 50_000, title: 200, question: 2_000, sentences: 60 } as const;

export type CheckSource = { title: string; text: string };
export type CheckInput = { answer: string; question: string; sources: CheckSource[] };

export type ClaimStatus = "supported" | "partly_supported" | "unsupported";
export type Claim = { text: string; status: ClaimStatus; score: number; source: number | null; missingNumbers: string[] };
export type CheckVerdict = "grounded" | "partly_grounded" | "not_grounded" | "unverifiable";

export type CheckResult = {
	verdict: CheckVerdict;
	score: number;
	summary: string;
	claims: Claim[];
	sensitiveData: string[];
};

const STOP = new Set(
	"the and for are but not you all any can had her was one our out has have this that with from they will would there their what about which when your into than then them these those been being were also more most such only other some very just over under onto upon each both does did doing its it's is it of to in on at by an a as or be if so no do we he she his him our us my me".split(
		" "
	)
);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The request body, checked: an answer, an optional question, up to ten sources. */
export function parseCheckInput(body: unknown): [string | null, CheckInput | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.COPILOT_INVALID_BODY, null];
	const answer = typeof body.answer === "string" ? body.answer.trim() : "";
	if (!answer) return [m.COPILOT_ANSWER_REQUIRED, null];
	if (answer.length > CHECK_LIMITS.answer) return [m.COPILOT_TEXT_TOO_LONG("answer", CHECK_LIMITS.answer), null];
	if (body.question !== undefined && typeof body.question !== "string") return [m.COPILOT_INVALID_FIELD("question"), null];
	const question = typeof body.question === "string" ? body.question.trim().slice(0, CHECK_LIMITS.question) : "";
	const sources: CheckSource[] = [];
	if (body.sources !== undefined) {
		if (!Array.isArray(body.sources) || body.sources.length > CHECK_LIMITS.sources) return [m.COPILOT_SOURCES_INVALID(CHECK_LIMITS.sources), null];
		for (const raw of body.sources) {
			// A plain string is a source's text.
			const item = typeof raw === "string" ? { text: raw } : raw;
			if (!isObject(item) || typeof item.text !== "string" || !item.text.trim()) return [m.COPILOT_SOURCES_INVALID(CHECK_LIMITS.sources), null];
			if (item.text.length > CHECK_LIMITS.source) return [m.COPILOT_TEXT_TOO_LONG("sources.text", CHECK_LIMITS.source), null];
			if (item.title !== undefined && typeof item.title !== "string") return [m.COPILOT_INVALID_FIELD("sources.title"), null];
			sources.push({ title: typeof item.title === "string" ? item.title.trim().slice(0, CHECK_LIMITS.title) : "", text: item.text });
		}
	}
	return [null, { answer, question, sources }];
}

function words(text: string): string[] {
	return (text.toLowerCase().normalize("NFKD").match(/[a-z0-9][a-z0-9'-]*/g) || [])
		.map((w) => w.replace(/'s$/, ""))
		.filter((w) => (w.length >= 3 || /\d/.test(w)) && !STOP.has(w));
}

const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");

function numbers(text: string): string[] {
	return Array.from(new Set((text.match(/\d+(?:[.,]\d+)*%?/g) || []).map((n) => n.replace(/,/g, ""))));
}

/** Sentences of an answer: split on ., !, ? and line breaks; list markers dropped. */
export function sentences(text: string): string[] {
	return text
		.replace(/\r/g, "")
		.split(/(?<=[.!?])\s+|\n+/)
		.map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim())
		.filter((s) => words(s).length >= 2)
		.slice(0, CHECK_LIMITS.sentences);
}

type Indexed = { stems: Set<string>; numbers: Set<string> };

function index(text: string): Indexed {
	return { stems: new Set(words(text).map(stem)), numbers: new Set(numbers(text)) };
}

export function checkAnswer(input: CheckInput): CheckResult {
	const m = getMessage();
	const sensitiveData = Array.from(new Set(findSensitiveValues(input.answer).map((f) => f.kind))).sort();
	const parts = sentences(input.answer);
	if (!input.sources.length) {
		return { verdict: "unverifiable", score: 0, summary: m.COPILOT_CHECK_SUMMARY("unverifiable", 0, parts.length), claims: [], sensitiveData };
	}
	const indexed = input.sources.map((s) => index(`${s.title}\n${s.text}`));
	const claims: Claim[] = parts.map((sentence) => {
		const terms = Array.from(new Set(words(sentence).map(stem)));
		const nums = numbers(sentence);
		let best = { score: 0, source: null as number | null, missing: nums };
		indexed.forEach((src, i) => {
			const hit = terms.filter((t) => src.stems.has(t)).length;
			const score = terms.length ? hit / terms.length : 0;
			const missing = nums.filter((n) => !src.numbers.has(n));
			// Prefer the source with the fewest missing numbers, then the most words.
			if (best.source === null || missing.length < best.missing.length || (missing.length === best.missing.length && score > best.score)) {
				best = { score, source: i, missing };
			}
		});
		const status: ClaimStatus = best.score >= 0.6 && !best.missing.length ? "supported" : best.score >= 0.35 ? "partly_supported" : "unsupported";
		return { text: sentence.length > 300 ? `${sentence.slice(0, 299)}…` : sentence, status, score: Math.round(best.score * 100) / 100, source: status === "unsupported" ? null : best.source, missingNumbers: best.missing };
	});
	const points = claims.reduce((sum, c) => sum + (c.status === "supported" ? 1 : c.status === "partly_supported" ? 0.5 : 0), 0);
	const score = claims.length ? Math.round((points / claims.length) * 100) / 100 : 0;
	const verdict: CheckVerdict = !claims.length ? "unverifiable" : score >= 0.8 ? "grounded" : score >= 0.5 ? "partly_grounded" : "not_grounded";
	return { verdict, score, summary: m.COPILOT_CHECK_SUMMARY(verdict, claims.filter((c) => c.status !== "supported").length, claims.length), claims, sensitiveData };
}
