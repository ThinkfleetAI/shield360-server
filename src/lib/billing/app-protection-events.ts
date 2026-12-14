import type { ProtectionEventGate } from "@/lib/billing/app-protection";
import type { RaspRetentionDays } from "@/lib/platform/retention/rasp-retention";

// SHIELD: free app protection — which records in an ingest request are WAF and
// RASP events, and taking the ones past the free tool's monthly cap out before
// anything is written. Pure apart from the gate it is handed.
//
//   RASP     the SDK's `shield360.rasp.event` records on /api/guard/events.
//            Component and vulnerability reports are not events and pass.
//   WAF      Shield360 Edge's `shield360.edge.event` span events in an OTLP
//            trace export. Only the events are taken out; the spans (the
//            request telemetry, metered as spans) stay.
//
// What the cap drops was already acted on where it ran: the SDK blocked or
// reported, Edge allowed or refused the request. Only the record is not kept.

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The span event Shield360 Edge records a WAF decision as (runtime-events/shared.ts EDGE_EVENT_NAME). */
export const EDGE_WAF_EVENT_NAME = "shield360.edge.event";

const isWafEvent = (event: unknown) => obj(event).name === EDGE_WAF_EVENT_NAME;

/** WAF events in a decoded trace export. */
export function countWafEvents(request: Obj): number {
	let n = 0;
	for (const rs of list(request.resourceSpans)) {
		for (const ss of list(obj(rs).scopeSpans)) {
			for (const span of list(obj(ss).spans)) n += list(obj(span).events).filter(isWafEvent).length;
		}
	}
	return n;
}

/** Keeps the first `keep` WAF events of a decoded trace export, in place; returns how many were taken out. */
export function dropWafEventsAfter(request: Obj, keep: number): number {
	let seen = 0;
	let dropped = 0;
	for (const rs of list(request.resourceSpans)) {
		for (const ss of list(obj(rs).scopeSpans)) {
			for (const span of list(obj(ss).spans)) {
				if (!span || typeof span !== "object" || Array.isArray(span)) continue;
				const events = list((span as Obj).events);
				if (!events.some(isWafEvent)) continue;
				const kept = events.filter((event) => {
					if (!isWafEvent(event)) return true;
					seen += 1;
					if (seen <= keep) return true;
					dropped += 1;
					return false;
				});
				(span as Obj).events = kept;
			}
		}
	}
	return dropped;
}

/** Applies the gate to a decoded trace export's WAF events, in place. Returns how many were not stored. */
export async function capWafEvents(request: Obj, gate: ProtectionEventGate): Promise<number> {
	const count = countWafEvents(request);
	if (!count) return 0;
	const keep = await gate(count);
	return keep >= count ? 0 : dropWafEventsAfter(request, keep);
}

/**
 * Applies the gate to the records matching `isEvent`: the first ones the gate
 * allows are kept, the rest left out. Returns the records to write and how
 * many were not stored. Records that are not events always stay.
 */
export async function capRecords<T>(records: T[], isEvent: (record: T) => boolean, gate: ProtectionEventGate): Promise<{ kept: T[]; capped: number }> {
	const events = records.filter(isEvent);
	if (!events.length) return { kept: records, capped: 0 };
	const keep = await gate(events.length);
	if (keep >= events.length) return { kept: records, capped: 0 };
	const over = new Set(events.slice(Math.max(0, keep)));
	return { kept: records.filter((record) => !over.has(record)), capped: over.size };
}

/** The tenant's RASP periods, none longer than the free tool's retention (null: unchanged). */
export function withPlanRetention(days: RaspRetentionDays, planDays: number | null): RaspRetentionDays {
	if (planDays === null || !Number.isInteger(planDays) || planDays < 1) return days;
	return { events: Math.min(days.events, planDays), snippets: Math.min(days.snippets, planDays), components: Math.min(days.components, planDays) };
}
