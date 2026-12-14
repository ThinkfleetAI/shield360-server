// A unified diff as GitHub returns it for one file of a commit: the hunks
// only, no `diff --git` header. Parsed into the lines a commit removed and
// added, each with its line number, plus the hunks themselves so a rule can
// look at the lines around an added one.

export type PatchLineKind = "add" | "remove" | "context";

export type PatchLine = {
	kind: PatchLineKind;
	text: string;
	/** Line number in the new file (add and context lines). */
	newLine?: number;
	/** Line number in the old file (remove and context lines). */
	oldLine?: number;
};

export type PatchHunk = {
	oldStart: number;
	newStart: number;
	lines: PatchLine[];
};

export type ParsedPatch = {
	hunks: PatchHunk[];
	added: Array<{ line: number; text: string }>;
	removed: Array<{ line: number; text: string }>;
};

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parsePatch(patch: string | null | undefined): ParsedPatch {
	const result: ParsedPatch = { hunks: [], added: [], removed: [] };
	if (!patch) return result;

	let hunk: PatchHunk | null = null;
	let oldLine = 0;
	let newLine = 0;

	for (const raw of patch.split("\n")) {
		const header = raw.match(HUNK_HEADER);
		if (header) {
			oldLine = Number(header[1]);
			newLine = Number(header[3]);
			hunk = { oldStart: oldLine, newStart: newLine, lines: [] };
			result.hunks.push(hunk);
			continue;
		}
		if (!hunk) continue;
		if (raw.startsWith("\\")) continue; // "\ No newline at end of file"

		const marker = raw[0];
		const text = raw.slice(1);
		if (marker === "+") {
			hunk.lines.push({ kind: "add", text, newLine });
			result.added.push({ line: newLine, text });
			newLine += 1;
		} else if (marker === "-") {
			hunk.lines.push({ kind: "remove", text, oldLine });
			result.removed.push({ line: oldLine, text });
			oldLine += 1;
		} else {
			// A context line, including an empty string for a blank line.
			hunk.lines.push({ kind: "context", text: marker === " " ? text : raw, oldLine, newLine });
			oldLine += 1;
			newLine += 1;
		}
	}
	return result;
}
