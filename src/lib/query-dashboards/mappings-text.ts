import { THRESHOLD_COLORS, type ThresholdColor, type ValueMapping } from "@/lib/query-dashboards/definition";

// SHIELD: value mappings — the panel editor's one-per-line text:
//   1 = Up success
//   0 = Down error
//   0..99.9 = Degraded warning
//   100.. = Healthy
// (a value or a range "from..to", either end open, then the words, then an
// optional color: success, warning or error). The server checks the result
// again (definition.ts). Pure.

const NUM = "-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[-+]?\\d+)?";
const LINE = new RegExp(`^(?:(${NUM})|(${NUM})?\\.\\.(${NUM})?)\\s*=\\s*(.+?)(?:\\s+(${THRESHOLD_COLORS.join("|")}))?$`, "i");

export function mappingsFromText(text: string): { mappings: ValueMapping[]; bad: string | null } {
	const mappings: ValueMapping[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		const m = LINE.exec(line);
		if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return { mappings, bad: line };
		const label = m[4].trim();
		const color = m[5] ? (m[5].toLowerCase() as ThresholdColor) : null;
		if (m[1] !== undefined) mappings.push({ type: "value", value: Number(m[1]), text: label, color });
		else mappings.push({ type: "range", from: m[2] === undefined ? null : Number(m[2]), to: m[3] === undefined ? null : Number(m[3]), text: label, color });
	}
	return { mappings, bad: null };
}

export function mappingsToText(mappings: readonly ValueMapping[]): string {
	return mappings
		.map((mp) => {
			const left = mp.type === "value" ? String(mp.value) : `${mp.from ?? ""}..${mp.to ?? ""}`;
			return `${left} = ${mp.text}${mp.color ? ` ${mp.color}` : ""}`;
		})
		.join("\n");
}
