// SHIELD: transports — a line diff of two prompt versions, for the screen.
// Pure. Longest common subsequence over lines; beyond the line limit the rest
// is compared as one block, and the diff says it was cut.

import { TRANSPORT_LIMITS } from "./types";

export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

export function lineDiff(before: string, after: string, limit: number = TRANSPORT_LIMITS.diffLines): { lines: DiffLine[]; truncated: boolean } {
	const a = before ? before.split("\n") : [];
	const b = after ? after.split("\n") : [];
	const truncated = a.length > limit || b.length > limit;
	const x = a.slice(0, limit);
	const y = b.slice(0, limit);
	const n = x.length;
	const k = y.length;
	// lcs[i][j]: the common subsequence length of x[i..] and y[j..].
	const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(k + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = k - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
	}
	const lines: DiffLine[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < k) {
		if (x[i] === y[j]) {
			lines.push({ kind: "same", text: x[i] });
			i++;
			j++;
		} else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
			lines.push({ kind: "removed", text: x[i++] });
		} else {
			lines.push({ kind: "added", text: y[j++] });
		}
	}
	while (i < n) lines.push({ kind: "removed", text: x[i++] });
	while (j < k) lines.push({ kind: "added", text: y[j++] });
	return { lines, truncated };
}

/** A prompt's text as stored, for reading: Prompt Hub keeps line breaks escaped. */
export const readablePrompt = (text: string) => text.replace(/\\n/g, "\n");

/** What changed in an approved-model list, entry by entry. */
export function listChanges(before: string[] = [], after: string[] = []) {
	const b = new Set(before);
	const a = new Set(after);
	return { added: after.filter((v) => !b.has(v)), removed: before.filter((v) => !a.has(v)) };
}
