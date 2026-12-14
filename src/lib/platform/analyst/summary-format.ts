/**
 * SHIELD: AI analyst summaries, readable — what a model wrote, made fit to
 * show: anything it said before its first section ("Now I have a
 * comprehensive picture…") is dropped, horizontal rules go, and a markdown
 * table becomes a bullet list (the app's markdown renderer draws no tables).
 * Also a one-line, plain-text preview for lists. Pure; safe in the browser.
 */

const HEADING = /^#{1,6}\s+\S/;
const RULE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const cells = (row: string) =>
	row
		.trim()
		.replace(/^\|/, "")
		.replace(/\|$/, "")
		.split("|")
		.map((c) => c.trim());

/** Tables as bullets: each body row "first — the rest", the header row dropped. */
function tablesToBullets(lines: string[]): string[] {
	const out: string[] = [];
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i];
		if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEPARATOR.test(lines[i + 1])) {
			i += 1; // header and separator
			while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1])) {
				i += 1;
				const [first, ...rest] = cells(lines[i]).filter(Boolean);
				if (first) out.push(`- ${first}${rest.length ? ` — ${rest.join(" · ")}` : ""}`);
			}
			continue;
		}
		if (TABLE_SEPARATOR.test(line) && line.includes("|")) continue;
		out.push(line);
	}
	return out;
}

/** The summary as markdown fit to show. */
export function tidyAnalystSummary(text: string): string {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	const first = lines.findIndex((l) => HEADING.test(l.trim()));
	const body = (first > 0 ? lines.slice(first) : lines).filter((l) => !RULE.test(l));
	return tablesToBullets(body)
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

const PREVIEW_MAX = 220;

/** One line of plain text: the start of the first section, markdown removed. */
export function analystSummaryPreview(text: string): string {
	const lines = tidyAnalystSummary(text).split("\n");
	const start = lines.findIndex((l) => HEADING.test(l.trim()));
	const section: string[] = [];
	for (const line of lines.slice(start + 1)) {
		if (HEADING.test(line.trim())) break;
		section.push(line);
	}
	const plain = (section.join(" ").trim() || lines.filter((l) => !HEADING.test(l.trim())).join(" "))
		.replace(/[*_`#>]/g, "")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/^\s*-\s+/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return plain.length > PREVIEW_MAX ? `${plain.slice(0, PREVIEW_MAX - 1).trimEnd()}…` : plain;
}
