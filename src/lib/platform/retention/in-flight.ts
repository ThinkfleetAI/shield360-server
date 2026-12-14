import type { InFlightItem } from "@/lib/platform/retention/content";
import type { DataRetentionSettings } from "@/lib/platform/retention/model";

// SHIELD: data retention — content in flight.
//
// Content the organisation does not store still passes through ingest on its
// way to being dropped. An evaluation that should run on it (and then let it
// go) registers a tap here: ingest hands the tap every piece of content it
// finds in a request, before anything is decided about it, together with the
// tenant and the setting that applies. Nothing is registered by default, so
// nothing is collected.
//
// A tap must not keep what it is given beyond its own evaluation, and must not
// slow ingest down: it is called without waiting, and a tap that throws or
// rejects is ignored.

/**
 * One span that carried content, as a tap needs it: who it is, the attributes
 * left on it once content was taken out (never content), and the content
 * that arrived on it, as text.
 */
export type InFlightSpan = {
	traceId: string;
	spanId: string;
	name: string;
	kind: string;
	statusCode: string;
	/** Start time as a ClickHouse DateTime64(9) literal, UTC. */
	startTime: string;
	attributes: Record<string, string>;
	resourceAttributes: Record<string, string>;
	content: Array<{ family: InFlightItem["family"]; key: string; location: "span" | "event"; text: string }>;
};

export type InFlightContent = {
	tenantId: string;
	signal: "traces" | "logs" | "metrics";
	settings: DataRetentionSettings;
	items: InFlightItem[];
	/** Traces only: the content grouped by the span it arrived on. */
	spans?: InFlightSpan[];
};

export type InFlightTap = (content: InFlightContent) => void | Promise<void>;

// SHIELD: in-flight evaluation — the tap lives on the process, not the module.
// Next.js bundles instrumentation (where the tap is registered) apart from
// the route handlers (where ingest delivers), so a module-level variable
// would be two variables.
const TAP_KEY = Symbol.for("shield360.retention.inFlightTap");
type TapHolder = { [TAP_KEY]?: InFlightTap | null };
const holder = globalThis as unknown as TapHolder;

/** Registers the one tap (replacing any other); pass null to remove it. */
export function setInFlightContentTap(next: InFlightTap | null): void {
	holder[TAP_KEY] = next;
}

/** Whether anything wants content in flight; ingest only collects it when so. */
export function hasInFlightContentTap(): boolean {
	return typeof holder[TAP_KEY] === "function";
}

/** Hands content to the tap, without waiting and without letting it fail ingest. */
export function deliverInFlightContent(content: InFlightContent): void {
	const current = holder[TAP_KEY];
	if (!current || !content.items.length) return;
	try {
		const result = current(content);
		if (result && typeof (result as Promise<void>).catch === "function") (result as Promise<void>).catch(() => undefined);
	} catch {
		// A tap's failure is its own.
	}
}
