// SHIELD: code security — CVSS base scores from vector strings, and the
// severity band a score falls in.
//
// OSV gives severity as a CVSS vector, not a number. The v3.0/v3.1 and v2
// base-score formulas are short and public (FIRST's specifications), so they
// are computed here rather than trusted from elsewhere. A CVSS v4 vector is
// not scored: its formula is a large lookup table, and the advisory's own
// label is used instead (osv.ts).

export const SEVERITY_BANDS = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"] as const;
export type SeverityBand = (typeof SEVERITY_BANDS)[number];

function metrics(vector: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const part of vector.split("/")) {
		const [key, value] = part.split(":");
		if (key && value && !out.has(key)) out.set(key, value);
	}
	return out;
}

/** CVSS v3.1 Roundup: the smallest one-decimal number at least the input, free of floating-point error. */
function roundUp(value: number): number {
	const scaled = Math.round(value * 100000);
	return scaled % 10000 === 0 ? scaled / 100000 : (Math.floor(scaled / 10000) + 1) / 10;
}

const V3 = {
	AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
	AC: { L: 0.77, H: 0.44 },
	UI: { N: 0.85, R: 0.62 },
	CIA: { H: 0.56, L: 0.22, N: 0 },
} as const;

/** The base score of a `CVSS:3.0/…` or `CVSS:3.1/…` vector, or null when it is not one. */
export function cvss3BaseScore(vector: string): number | null {
	if (!/^CVSS:3\.[01]\//.test(vector)) return null;
	const m = metrics(vector);
	const av = V3.AV[m.get("AV") as keyof typeof V3.AV];
	const ac = V3.AC[m.get("AC") as keyof typeof V3.AC];
	const ui = V3.UI[m.get("UI") as keyof typeof V3.UI];
	const scope = m.get("S");
	const c = V3.CIA[m.get("C") as keyof typeof V3.CIA];
	const i = V3.CIA[m.get("I") as keyof typeof V3.CIA];
	const a = V3.CIA[m.get("A") as keyof typeof V3.CIA];
	const prKey = m.get("PR");
	if (av === undefined || ac === undefined || ui === undefined || c === undefined || i === undefined || a === undefined) return null;
	if (scope !== "U" && scope !== "C") return null;
	const changed = scope === "C";
	const pr = prKey === "N" ? 0.85 : prKey === "L" ? (changed ? 0.68 : 0.62) : prKey === "H" ? (changed ? 0.5 : 0.27) : undefined;
	if (pr === undefined) return null;
	const iss = 1 - (1 - c) * (1 - i) * (1 - a);
	const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * Math.pow(iss - 0.02, 15) : 6.42 * iss;
	const exploitability = 8.22 * av * ac * pr * ui;
	if (impact <= 0) return 0;
	return changed ? roundUp(Math.min(1.08 * (impact + exploitability), 10)) : roundUp(Math.min(impact + exploitability, 10));
}

const V2 = {
	AV: { L: 0.395, A: 0.646, N: 1 },
	AC: { H: 0.35, M: 0.61, L: 0.71 },
	Au: { M: 0.45, S: 0.56, N: 0.704 },
	CIA: { N: 0, P: 0.275, C: 0.66 },
} as const;

/** The base score of a CVSS v2 vector (`AV:N/AC:L/Au:N/C:P/I:P/A:P`, optionally in parentheses), or null. */
export function cvss2BaseScore(vector: string): number | null {
	const m = metrics(vector.replace(/^\(|\)$/g, "").replace(/^CVSS:2\.0\//, ""));
	const av = V2.AV[m.get("AV") as keyof typeof V2.AV];
	const ac = V2.AC[m.get("AC") as keyof typeof V2.AC];
	const au = V2.Au[m.get("Au") as keyof typeof V2.Au];
	const c = V2.CIA[m.get("C") as keyof typeof V2.CIA];
	const i = V2.CIA[m.get("I") as keyof typeof V2.CIA];
	const a = V2.CIA[m.get("A") as keyof typeof V2.CIA];
	if (av === undefined || ac === undefined || au === undefined || c === undefined || i === undefined || a === undefined) return null;
	const impact = 10.41 * (1 - (1 - c) * (1 - i) * (1 - a));
	const exploitability = 20 * av * ac * au;
	const f = impact === 0 ? 0 : 1.176;
	return Math.round((0.6 * impact + 0.4 * exploitability - 1.5) * f * 10) / 10;
}

/** The qualitative band of a base score (CVSS v3 ranges; v2 scores use the same cut-offs). 0.0 is "none", shown as UNKNOWN. */
export function severityOfScore(score: number | null | undefined): SeverityBand {
	if (score === null || score === undefined || !Number.isFinite(score) || score <= 0) return "UNKNOWN";
	if (score >= 9) return "CRITICAL";
	if (score >= 7) return "HIGH";
	if (score >= 4) return "MEDIUM";
	return "LOW";
}

/** A label as advisory databases write it (GHSA's MODERATE, Ubuntu's "medium", "Important") as a band, or UNKNOWN. */
export function severityOfLabel(label: unknown): SeverityBand {
	const v = typeof label === "string" ? label.trim().toUpperCase() : "";
	switch (v) {
		case "CRITICAL":
			return "CRITICAL";
		case "HIGH":
		case "IMPORTANT":
			return "HIGH";
		case "MEDIUM":
		case "MODERATE":
			return "MEDIUM";
		case "LOW":
		case "NEGLIGIBLE":
			return "LOW";
		default:
			return "UNKNOWN";
	}
}
