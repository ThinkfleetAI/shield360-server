// Colours for chart series, as real colour values.
//
// constants/chart-colors.ts returns Tailwind class fragments ("violet-600") for
// components that take Tailwind colour names. An SVG `fill` needs an actual
// colour: handed "violet-600" the browser draws black. It also shuffles, so a
// series would change colour on every render.
//
// These are stable per series name, so a tool keeps its colour across charts,
// screens and reloads — which is what lets a reader stop checking the legend.

/** Tools people will recognise by colour, fixed so every chart agrees. */
const KNOWN: Record<string, string> = {
	"claude-code": "#d97757", // Anthropic's clay
	claude: "#d97757",
	codex: "#10a37f", // OpenAI green
	chatgpt: "#10a37f",
	cursor: "#0ea5e9",
	gemini: "#4285f4",
	copilot: "#8b5cf6",
};

const PALETTE = [
	"#7c3aed",
	"#f97316",
	"#0ea5e9",
	"#16a34a",
	"#db2777",
	"#eab308",
	"#0891b2",
	"#dc2626",
	"#65a30d",
	"#9333ea",
];

/** A colour for this series, the same every time it is asked for. */
export function seriesColor(name: string): string {
	const key = (name || "").toLowerCase();
	if (KNOWN[key]) return KNOWN[key];
	let hash = 0;
	for (let i = 0; i < key.length; i += 1) {
		hash = (hash * 31 + key.charCodeAt(i)) | 0;
	}
	return PALETTE[Math.abs(hash) % PALETTE.length];
}
