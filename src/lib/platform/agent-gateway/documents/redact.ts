import { BuiltinInspectionAdapter } from "@/lib/platform/connectors/inspection/builtin/adapter";

// Sensitive values out of a document before an agent sees it.
//
// The platform's own detector — in-process, nothing sent anywhere — finds
// payment cards, national ids, credentials, keys and the like; anything rated
// high or critical is replaced with a marker naming what was there. The agent
// still reads the document; it does not read the card number in it.

const REDACT: ReadonlySet<string> = new Set(["critical", "high"]);
const detector = new BuiltinInspectionAdapter();

export type Redaction = { text: string; count: number; entities: string[] };

/**
 * How much text a finding covers. The detector finds a private key by its
 * BEGIN line; the key itself is the lines up to the END line, so all of it goes.
 */
function extent(text: string, entity: string, start: number, length: number): number {
	if (entity !== "private_key") return length;
	const end = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/.exec(text.slice(start));
	// No END line: the rest of the text is the key, as far as anyone can tell.
	return end ? end.index + end[0].length : text.length - start;
}

export async function redactSensitive(text: string, subjectId: string): Promise<Redaction> {
	const findings = (await detector.inspect([{ id: subjectId, source: "agent-gateway", field: "document", text }])).filter((f) =>
		REDACT.has(f.severity)
	);
	// Spans to remove, merged where they overlap (two rules on one value, or a
	// match inside a key block), so each is replaced once and none is skipped.
	const spans = findings
		.map((f) => ({ start: f.start, end: f.start + extent(text, f.entity, f.start, f.length), entity: f.entity }))
		.sort((a, b) => a.start - b.start || b.end - a.end);
	const merged: typeof spans = [];
	for (const span of spans) {
		const last = merged[merged.length - 1];
		if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
		else merged.push({ ...span });
	}
	let out = "";
	let at = 0;
	for (const span of merged) {
		out += `${text.slice(at, span.start)}[REDACTED ${span.entity}]`;
		at = span.end;
	}
	out += text.slice(at);
	return { text: out, count: merged.length, entities: Array.from(new Set(merged.map((s) => s.entity))) };
}
