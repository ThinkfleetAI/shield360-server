// SHIELD: the shield360.ai self-assessment, scored on the server.
//
// The page (marketing/assessment.html in shield360-marketing) encodes a result
// as one role letter and eighteen answer digits, the same string it puts after
// "#r=" in a results link. The report email is built from that string alone:
// nothing the visitor typed except their address and company reaches an email,
// so the endpoint cannot be used to send someone arbitrary text.
//
// Keep AREAS and the scoring below in step with DOMAINS, BANDS and score() on
// the page. Six areas of three questions; each answer scores 0-3, and "Not
// sure" (9) scores zero.

export const AREAS = [
	"Visibility",
	"Cost and attribution",
	"Keys and access",
	"Data protection",
	"Audit and evidence",
	"Policy and ownership",
] as const;

export type Area = (typeof AREAS)[number];

export const ROLES = { s: "Security", f: "Finance", c: "Compliance, privacy or legal", e: "Engineering, platform or IT", x: "Executive or other" } as const;

export type Band = "Governed" | "Managed" | "Emerging" | "Ad hoc";

export type AssessmentResult = {
	/** The encoded string, validated: safe to put back in a link. */
	code: string;
	role: string | null;
	overall: number;
	band: Band;
	areas: { area: Area; score: number; band: Band }[];
	/** The three lowest-scoring areas, weakest first. */
	weakest: Area[];
	unsure: number;
};

const QUESTIONS_PER_AREA = 3;
const UNSURE = "9";
const CODE = /^[-sfcex][0-39]{18}$/;

export function bandFor(score: number): Band {
	if (score >= 85) return "Governed";
	if (score >= 60) return "Managed";
	if (score >= 35) return "Emerging";
	return "Ad hoc";
}

/** The result a code describes, or null when it is not one the page could have made. */
export function parseResultCode(value: unknown): AssessmentResult | null {
	if (typeof value !== "string" || !CODE.test(value)) return null;
	const answers = value.slice(1).split("");
	let unsure = 0;
	const areas = AREAS.map((area, i) => {
		let sum = 0;
		for (const answer of answers.slice(i * QUESTIONS_PER_AREA, (i + 1) * QUESTIONS_PER_AREA)) {
			if (answer === UNSURE) unsure++;
			else sum += Number(answer);
		}
		const score = Math.round((sum / (QUESTIONS_PER_AREA * 3)) * 100);
		return { area, score, band: bandFor(score) };
	});
	const overall = Math.round(areas.reduce((n, a) => n + a.score, 0) / areas.length);
	// Stable: ties keep page order, as the page's own sort does.
	const weakest = areas
		.map((a, i) => ({ ...a, i }))
		.sort((a, b) => a.score - b.score || a.i - b.i)
		.slice(0, 3)
		.map((a) => a.area);
	const role = value[0] === "-" ? null : ROLES[value[0] as keyof typeof ROLES];
	return { code: value, role, overall, band: bandFor(overall), areas, weakest, unsure };
}
