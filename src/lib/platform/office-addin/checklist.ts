// SHIELD: Shield360 for Microsoft 365 — a procedure's steps from the text an
// administrator wrote in the Context hub. Pure, so the add-in and the server
// agree and it is easy to test.
//
// When the text has list items (`- `, `* `, `1. `, `- [ ] `), those are the
// steps and anything else (a heading, a paragraph) is left out. Without list
// items every non-empty line is a step. Markdown headings never are.

const MAX_STEPS = 50;
const MAX_STEP_CHARS = 300;
const ITEM = /^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d{1,3}[.)]\s+)(.*)$/;

export function parseChecklist(text: string): string[] {
	const lines = String(text || "").split(/\r?\n/);
	const items = lines.map((l) => ITEM.exec(l)?.[1]?.trim() || "").filter(Boolean);
	const steps = items.length ? items : lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
	return steps.slice(0, MAX_STEPS).map((s) => (s.length > MAX_STEP_CHARS ? `${s.slice(0, MAX_STEP_CHARS - 1)}…` : s));
}
