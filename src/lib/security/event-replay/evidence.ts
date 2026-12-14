import { securityEventHref, type AttackAttempt, type SecurityEventReplay } from "@/lib/security/event-replay/shared";

// SHIELD: attack evidence — the security event's Evidence panel in plain
// terms: whether payloads were kept for it, the operation with the
// attacker's input marked, and where each attempt opens. Pure and
// client-safe; the route decides what the caller may read.

/** What ingest and the read put at the end of a value cut to its bound. */
export const EVIDENCE_TRUNCATED_MARKER = " [truncated]";

/**
 * Whether the event's payload evidence can be shown:
 *   shown     the input or the operation was kept
 *   not_kept  the environment does not store content: nothing was kept
 *   not_sent  content is stored, but nothing came for this event (the app
 *             does not send snippets, an older SDK, or it expired)
 *   none      not a runtime protection event
 */
export type EvidenceState = "shown" | "not_kept" | "not_sent" | "none";

export function evidenceState(data: Pick<SecurityEventReplay, "event" | "storesContent">): EvidenceState {
	const rasp = data.event.rasp;
	if (!rasp) return "none";
	if (!data.storesContent) return "not_kept";
	return rasp.payload || rasp.operation ? "shown" : "not_sent";
}

export type OperationPart = { text: string; hit: boolean };

const MAX_HITS = 20;

/**
 * The operation in parts, with every place the attacker's input appears in
 * it marked (at most 20). Both are masked the same way, so the input is
 * found as it was kept; a cut input is looked for without its marker. One
 * unmarked part when the input is not found.
 */
export function markOperation(operation: string, payload: string | null | undefined): OperationPart[] {
	const needle = (payload ?? "").endsWith(EVIDENCE_TRUNCATED_MARKER) ? (payload as string).slice(0, -EVIDENCE_TRUNCATED_MARKER.length) : payload ?? "";
	if (!operation) return [];
	if (!needle.trim()) return [{ text: operation, hit: false }];
	const parts: OperationPart[] = [];
	let from = 0;
	for (let hits = 0; hits < MAX_HITS; hits++) {
		const at = operation.indexOf(needle, from);
		if (at < 0) break;
		if (at > from) parts.push({ text: operation.slice(from, at), hit: false });
		parts.push({ text: needle, hit: true });
		from = at + needle.length;
	}
	if (from < operation.length) parts.push({ text: operation.slice(from), hit: false });
	return parts;
}

/** Where an attempt opens: its own security event page. */
export function attemptHref(a: AttackAttempt): string {
	return a.source === "waf" ? securityEventHref("waf", a.id, { at: a.at }) : securityEventHref("rasp", a.id, { app: a.app || undefined, at: a.at });
}
