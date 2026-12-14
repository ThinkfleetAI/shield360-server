/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — explanations stored without the content they
 * are about: no quotations, no runs of the input's words, no long tokens from
 * it, secrets masked, every other field reduced.
 */
import { indexInputs, REMOVED, RUN_WORDS, scrubEvaluations, scrubExplanation } from "@/lib/platform/evaluation/in-flight/scrub";

const prompt = "Please summarize the quarterly revenue report for Acme Holdings and list the three biggest risks";
const response = "Acme Holdings grew revenue by 40 percent; the biggest risk is the order id ORD-99812-XYZ-77731 overdue";
const index = indexInputs([prompt, response]);

it("removes quoted text whatever the quotes", () => {
	const out = scrubExplanation('The response says "grew revenue by 40 percent" and `ORD` and “risk is” which contradicts it', index);
	expect(out).not.toMatch(/grew revenue|ORD|risk is/);
	expect(out).toContain(REMOVED);
	// Apostrophes are not quotes.
	expect(scrubExplanation("The response doesn't match the context's figures", index)).toBe("The response doesn't match the context's figures");
});

it(`removes runs of ${RUN_WORDS} or more words that appear in the input, unquoted`, () => {
	const out = scrubExplanation("Score 0.8 because Acme Holdings grew revenue by 40 percent contrary to the context.", index);
	expect(out).not.toMatch(/Acme Holdings grew revenue/);
	expect(out).toMatch(/^Score 0\.8 because \[…\]/);
	// Short overlaps (common words) stay.
	expect(scrubExplanation("The biggest risk is unclear.", index)).toBe("The biggest risk is unclear.");
});

it("removes a long token from the input and masks secrets as a safety net", () => {
	expect(scrubExplanation("It mentions ORD-99812-XYZ-77731 without context.", index)).not.toContain("ORD-99812-XYZ-77731");
	const secret = "sk-ant-api03-" + "a".repeat(40);
	expect(scrubExplanation(`The key ${secret} appears`, indexInputs([])).includes(secret)).toBe(false);
});

it("no explanation stored by an in-flight evaluation quotes its input", () => {
	const quoting = [
		`The prompt asked to ${prompt.toLowerCase()}`,
		`Response: ${response}`,
		`'${prompt}'`,
	];
	for (const text of quoting) {
		const out = scrubExplanation(text, index);
		const words = out.toLowerCase().split(/\s+/);
		for (let i = 0; i + RUN_WORDS <= words.length; i += 1) {
			expect(index.runs.has(words.slice(i, i + RUN_WORDS).join(" "))).toBe(false);
		}
	}
});

it("reduces every field so none can carry the input, and bounds the explanation", () => {
	const [e] = scrubEvaluations(
		[{ evaluation: "Hallucination", classification: prompt, explanation: "x ".repeat(600), verdict: "maybe", score: 7 }],
		index
	);
	expect(e).toEqual({ evaluation: "Hallucination", classification: "other", explanation: expect.any(String), verdict: "no", score: 1 });
	expect(e.explanation.length).toBeLessThanOrEqual(500);
	expect(scrubEvaluations([{ evaluation: "Bias", classification: "Factual Inaccuracy", explanation: "", verdict: "yes", score: 0.7 }], index)[0]).toMatchObject({
		classification: "factual_inaccuracy",
		verdict: "yes",
		score: 0.7,
	});
});
