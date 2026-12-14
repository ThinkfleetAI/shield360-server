// SHIELD: the AI risk self-assessment (/assess). Pure and browser-safe: the
// answers never leave the page. Each question is answered No (0), Partly
// (1), Mostly (2) or Yes (3); the score is the weighted share of the best
// possible answer, 0 to 100, and every question answered No or Partly is a
// next step.

export const ASSESS_AREAS = ["governance", "data", "agents", "operations", "suppliers"] as const;
export type AssessArea = (typeof ASSESS_AREAS)[number];

export type AssessQuestion = { id: string; area: AssessArea; weight: number; docs: string };

const DOCS = "https://docs.shield360.ai/latest/shield360";

export const ASSESS_QUESTIONS: AssessQuestion[] = [
	{ id: "inventory", area: "governance", weight: 3, docs: `${DOCS}/ai-inventory` },
	{ id: "owners", area: "governance", weight: 2, docs: `${DOCS}/ai-inventory` },
	{ id: "impact", area: "governance", weight: 2, docs: `${DOCS}/impact-assessments` },
	{ id: "accounts", area: "data", weight: 2, docs: `${DOCS}/ai-account-identity` },
	{ id: "sensitive", area: "data", weight: 3, docs: `${DOCS}/sensitive-data/overview` },
	{ id: "models", area: "data", weight: 2, docs: `${DOCS}/controls` },
	{ id: "agent_identity", area: "agents", weight: 3, docs: `${DOCS}/agent-authorization` },
	{ id: "agent_permissions", area: "agents", weight: 3, docs: `${DOCS}/agent-authorization` },
	{ id: "kill_switch", area: "agents", weight: 2, docs: `${DOCS}/agent-authorization#the-kill-switch` },
	{ id: "mcp", area: "agents", weight: 2, docs: `${DOCS}/prompt-injection#verified-and-pinned-mcp-services` },
	{ id: "monitoring", area: "operations", weight: 3, docs: `${DOCS}/prompt-injection` },
	{ id: "logs", area: "operations", weight: 2, docs: `${DOCS}/controls` },
	{ id: "spend", area: "operations", weight: 2, docs: `${DOCS}/budgets` },
	{ id: "vendors", area: "suppliers", weight: 2, docs: `${DOCS}/vendors` },
];

export type Answer = 0 | 1 | 2 | 3;
export type Answers = Partial<Record<string, Answer>>;

export type AssessLevel = "exposed" | "developing" | "managed" | "leading";

export type AssessResult = {
	score: number;
	level: AssessLevel;
	answered: number;
	areas: Record<AssessArea, number | null>;
	/** Questions answered No or Partly, heaviest first. */
	nextSteps: AssessQuestion[];
};

export function levelOf(score: number): AssessLevel {
	if (score >= 90) return "leading";
	if (score >= 70) return "managed";
	if (score >= 40) return "developing";
	return "exposed";
}

const isAnswer = (v: unknown): v is Answer => v === 0 || v === 1 || v === 2 || v === 3;

/** The result of the answers given; unanswered questions count as No. */
export function scoreAssessment(answers: Answers): AssessResult {
	let got = 0;
	let max = 0;
	let answered = 0;
	const byArea = new Map<AssessArea, { got: number; max: number }>();
	for (const q of ASSESS_QUESTIONS) {
		const raw = answers[q.id];
		const a = isAnswer(raw) ? raw : 0;
		if (isAnswer(raw)) answered += 1;
		got += a * q.weight;
		max += 3 * q.weight;
		const area = byArea.get(q.area) ?? { got: 0, max: 0 };
		area.got += a * q.weight;
		area.max += 3 * q.weight;
		byArea.set(q.area, area);
	}
	const score = max ? Math.round((got / max) * 100) : 0;
	const areas = Object.fromEntries(ASSESS_AREAS.map((area) => {
		const a = byArea.get(area);
		return [area, a && a.max ? Math.round((a.got / a.max) * 100) : null];
	})) as Record<AssessArea, number | null>;
	const nextSteps = ASSESS_QUESTIONS.filter((q) => {
		const raw = answers[q.id];
		return !isAnswer(raw) || raw <= 1;
	}).sort((a, b) => b.weight - a.weight);
	return { score, level: levelOf(score), answered, areas, nextSteps };
}
