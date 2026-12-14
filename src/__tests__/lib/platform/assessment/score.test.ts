import { ASSESS_QUESTIONS, levelOf, scoreAssessment } from "@/lib/platform/assessment/score";
import { ASSESS_QUESTION_TEXT } from "@/constants/messages/en";

// SHIELD: the AI risk self-assessment's scoring (/assess).

describe("AI risk self-assessment", () => {
	const all = (a: 0 | 1 | 2 | 3) => Object.fromEntries(ASSESS_QUESTIONS.map((q) => [q.id, a]));

	it("scores 0 to 100 by weight, with levels", () => {
		expect(scoreAssessment(all(3))).toMatchObject({ score: 100, level: "leading", answered: ASSESS_QUESTIONS.length, nextSteps: [] });
		expect(scoreAssessment(all(0))).toMatchObject({ score: 0, level: "exposed" });
		expect(scoreAssessment(all(2)).score).toBe(67);
		expect([levelOf(39), levelOf(40), levelOf(69), levelOf(70), levelOf(89), levelOf(90)]).toEqual(["exposed", "developing", "developing", "managed", "managed", "leading"]);
	});

	it("counts unanswered as No, and lists No and Partly as next steps, heaviest first", () => {
		const r = scoreAssessment({ ...all(3), owners: 1, sensitive: 0, logs: undefined });
		expect(r.answered).toBe(ASSESS_QUESTIONS.length - 1);
		expect(r.nextSteps.map((q) => q.id)).toEqual(["sensitive", "owners", "logs"]);
		expect(r.areas.governance).toBeLessThan(100);
		expect(r.areas.suppliers).toBe(100);
		// Not an answer: treated as No.
		expect(scoreAssessment({ inventory: 7 as never }).answered).toBe(0);
	});

	it("has the words for every question", () => {
		for (const q of ASSESS_QUESTIONS) expect(ASSESS_QUESTION_TEXT[q.id]).toEqual({ q: expect.any(String), fix: expect.any(String) });
	});
});
