import type { CollectionLevels } from "@/lib/platform/collector/collection-levels";
// SHIELD: NVIDIA OpenShell sandbox decisions follow the network level.
import { OPENSHELL_SPAN_PREFIX } from "@/lib/platform/openshell/attributes";
import { COLLECTOR_EVENTS } from "@/lib/platform/collector/tables";
import type { ReportedEvent } from "@/lib/platform/collector/ingest";
import { contentFamilyOf } from "@/lib/platform/retention/content";
// SHIELD: AI software inventory — names and identifiers only, re-checked here.
import { sanitiseAiSoftware } from "@/lib/platform/collector/ai-software";
// SHIELD: AI runtime signals — catalog hostnames and runtime ids, re-checked here.
import { sanitiseAiRuntime, sanitiseNetworkHosts } from "@/lib/platform/collector/ai-runtime-signals";

// Ingest's half of the collection policy: whatever a machine sends, nothing
// above the level that applies to the person it is about is kept.
//
// A current collector already stops at that level before anything leaves the
// machine. This is for the ones that do not — an old version, a machine that
// has not fetched policy since a narrowing, or a modified binary — so the
// promise does not rest on every endpoint being well-behaved.
//
// The levels come from one resolver (collection-levels.ts), through
// overrides.ts; this file only applies them.

/**
 * Who a record is about: every attribute that names a person. The collector
 * reports the account as `user.name`; coding-agent hooks stamp the account as
 * `coding_agent.os_user` and may add an e-mail as `gen_ai.user.name`. A record
 * naming several gets the strictest level among them.
 */
export const PERSON_ATTRIBUTES = ["user.name", "coding_agent.os_user", "gen_ai.user.name", "enduser.id"] as const;

const BROWSING_URL = "url.full";
const BROWSING_LEVEL = "shield360.browsing.level";
const KEY_FINGERPRINTS = "shield360.key_fingerprints";

type Attrs = Record<string, unknown>;
export type PeopleLevels = (names: unknown[]) => CollectionLevels;

export type FilterSummary = { dropped: number; narrowed: number };

function asAttrs(value: unknown): Attrs {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Attrs) : {};
}

function namesIn(...sources: Attrs[]): string[] {
	const names: string[] = [];
	for (const source of sources) {
		for (const key of PERSON_ATTRIBUTES) {
			const value = source[key];
			if (typeof value === "string" && value.trim()) names.push(value);
		}
	}
	return names;
}

/** scheme://host, the form the collector sends at the "domains" level. */
export function domainOnly(raw: unknown): string {
	if (typeof raw !== "string" || !raw) return "";
	try {
		const url = new URL(raw);
		return url.hostname ? `${url.protocol}//${url.hostname}` : "";
	} catch {
		return "";
	}
}

/**
 * Applies `levels` to one collector event's attributes. Returns null when the
 * event must not be kept at all, otherwise the attributes to keep (a copy when
 * anything was taken out).
 */
export function narrowCollectorEvent(name: unknown, attrs: Attrs, levels: CollectionLevels): { attrs: Attrs; changed: boolean } | null {
	if (name === COLLECTOR_EVENTS.browsingVisit) {
		if (levels.browsing === "off") return null;
		if (levels.browsing === "domains") {
			const url = domainOnly(attrs[BROWSING_URL]);
			if (!url) return null;
			const changed = url !== attrs[BROWSING_URL] || attrs[BROWSING_LEVEL] !== "domains";
			return { attrs: { ...attrs, [BROWSING_URL]: url, [BROWSING_LEVEL]: "domains" }, changed };
		}
		return { attrs, changed: false };
	}
	if (name === COLLECTOR_EVENTS.networkObservation) {
		if (levels.network === "off") return null;
		// SHIELD: AI hostnames — well-formed names only, bounded.
		const hosts = sanitiseNetworkHosts(attrs);
		if (levels.network === "connections" && hosts.attrs[KEY_FINGERPRINTS] !== undefined) {
			const rest = { ...hosts.attrs };
			delete rest[KEY_FINGERPRINTS];
			return { attrs: rest, changed: true };
		}
		return hosts;
	}
	// SHIELD: on-device AI is AI software: off drops the record; on keeps it
	// as collector/ai-runtime-signals.ts reduces it.
	if (name === COLLECTOR_EVENTS.aiRuntime) {
		if (levels.aiSoftware === "off") return null;
		return sanitiseAiRuntime(attrs);
	}
	// SHIELD: AI software inventory — off drops the record; on keeps it as
	// collector/ai-software.ts reduces it.
	if (name === COLLECTOR_EVENTS.aiSoftware) {
		if (levels.aiSoftware === "off") return null;
		return sanitiseAiSoftware(attrs);
	}
	// SHIELD: a prompt-injection detection keeps its masked snippets only at
	// full content capture; below that, rule ids and fingerprints only.
	if (name === COLLECTOR_EVENTS.injectionDetection && levels.contentCapture !== "full") {
		const stripped = withoutSnippets(attrs[INJECTION_FINDINGS]);
		if (stripped === attrs[INJECTION_FINDINGS]) return { attrs, changed: false };
		return { attrs: { ...attrs, [INJECTION_FINDINGS]: stripped }, changed: true };
	}
	// SHIELD: interaction records keep prompt and response text only at full
	// content capture; below that, the record without its text.
	if (name === COLLECTOR_EVENTS.aiInteraction && levels.contentCapture !== "full") {
		if (!attrs[INTERACTION_PROMPT] && !attrs[INTERACTION_RESPONSE]) return { attrs, changed: false };
		const rest = { ...attrs };
		delete rest[INTERACTION_PROMPT];
		delete rest[INTERACTION_RESPONSE];
		return { attrs: rest, changed: true };
	}
	// SHIELD: a sequence violation keeps its matched events' masked summaries
	// only at full content capture; below that, tool names only.
	if (name === COLLECTOR_EVENTS.sequenceViolation && levels.contentCapture !== "full") {
		const stripped = withoutSummaries(attrs[SEQUENCE_MATCHED]);
		if (stripped === attrs[SEQUENCE_MATCHED]) return { attrs, changed: false };
		return { attrs: { ...attrs, [SEQUENCE_MATCHED]: stripped }, changed: true };
	}
	return { attrs, changed: false };
}

const SEQUENCE_MATCHED = "shield360.sequence.matched";
const INTERACTION_PROMPT = "shield360.interaction.prompt";
const INTERACTION_RESPONSE = "shield360.interaction.response";

/** Matched events with each summary cut to the tool's name; unreadable ones dropped. */
function withoutSummaries(raw: unknown): unknown {
	if (typeof raw !== "string" || !raw.includes("summary")) return raw;
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return "[]";
		return JSON.stringify(
			list.map((e) => {
				if (!e || typeof e !== "object") return {};
				const event = e as Record<string, unknown>;
				return { ...event, summary: event.type === "Message" ? "user" : typeof event.tool === "string" ? event.tool : "" };
			})
		);
	} catch {
		return "[]";
	}
}

const INJECTION_FINDINGS = "shield360.injection.findings";

/** The findings JSON with every snippet removed; unreadable findings are dropped. */
function withoutSnippets(raw: unknown): unknown {
	if (typeof raw !== "string" || !raw.includes("snippet")) return raw;
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return "[]";
		return JSON.stringify(
			list.map((f) => {
				if (!f || typeof f !== "object") return {};
				const { snippet: _snippet, ...rest } = f as Record<string, unknown>;
				void _snippet;
				return rest;
			})
		);
	} catch {
		return "[]";
	}
}

/**
 * The events from one collector report that may be kept, each narrowed to the
 * level that applies to the person it names (its own `user.name`, else the
 * report's).
 */
export function filterCollectorEvents(
	events: ReportedEvent[],
	resource: Attrs,
	levelsFor: PeopleLevels
): { events: ReportedEvent[]; summary: FilterSummary } {
	const kept: ReportedEvent[] = [];
	const summary: FilterSummary = { dropped: 0, narrowed: 0 };
	const reportNames = namesIn(resource);
	for (const event of events) {
		const attrs = asAttrs(event?.attrs);
		const own = namesIn(attrs);
		const levels = levelsFor(own.length ? own : reportNames);
		const out = narrowCollectorEvent(event?.name, attrs, levels);
		if (!out) {
			summary.dropped += 1;
			continue;
		}
		if (out.changed) {
			summary.narrowed += 1;
			kept.push({ ...event, attrs: out.attrs });
		} else {
			kept.push(event);
		}
	}
	return { events: kept, summary };
}

// ---------------------------------------------------------------------------
// OTLP: coding-agent content, and collector events sent as log records.

/**
 * Attributes that carry what a person wrote or an agent read or produced.
 * Kept only at "full"; the CLI gates the same keys (cli/internal/otlp/attrs.go).
 * SHIELD: data retention — these exact keys, and every key the retention
 * classifier recognises as content (lib/platform/retention/content.ts), so a
 * person's narrowing and the organisation's setting agree on what content is.
 */
export const CONTENT_ATTRIBUTES = new Set([
	"gen_ai.input.messages",
	"gen_ai.output.messages",
	"gen_ai.system_instructions",
	"gen_ai.prompt",
	"gen_ai.completion",
	"gen_ai.tool.call.arguments",
	"gen_ai.tool.call.result",
	"coding_agent.tool.agent_message",
	"coding_agent.llm.thought.text",
	"coding_agent.git.commit.message",
	"coding_agent.git.pr.title",
	// Vendors' own exporters (Claude Code's user_prompt event, for one).
	"prompt",
	"user_prompt",
	"tool_input",
	"tool_result",
	// SHIELD: NVIDIA OpenShell — the path a sandbox's HTTP request went to.
	// The collector sends it only at "full"; this keeps it to "full" for the
	// person whatever a machine sends.
	"openshell.http.path",
]);

/** A shell command is cut to this outside "full", as the CLI does. */
export const COMMAND_ATTRIBUTE = "coding_agent.tool.command";
export const METADATA_COMMAND_LENGTH = 256;

/** Guard decisions are compliance evidence, kept in every mode (as the CLI keeps them). */
const ALWAYS_KEPT_SPAN_PREFIX = "coding_agent.guard.";

type KeyValue = { key?: unknown; value?: Record<string, unknown> };

function kvList(value: unknown): KeyValue[] {
	return Array.isArray(value) ? (value as KeyValue[]) : [];
}

function kvString(list: KeyValue[], key: string): string | undefined {
	const hit = list.find((kv) => kv?.key === key);
	const value = hit?.value?.stringValue;
	return typeof value === "string" ? value : undefined;
}

function kvAttrs(list: KeyValue[]): Attrs {
	const out: Attrs = {};
	for (const kv of list) {
		if (typeof kv?.key !== "string") continue;
		const v = kv.value?.stringValue;
		if (typeof v === "string") out[kv.key] = v;
	}
	return out;
}

/** Strips content from an attribute list in place. Returns how many were changed. */
function stripContent(list: KeyValue[]): number {
	let changed = 0;
	for (let i = list.length - 1; i >= 0; i -= 1) {
		const kv = list[i];
		if (typeof kv?.key !== "string") continue;
		if (kv.key !== COMMAND_ATTRIBUTE && (CONTENT_ATTRIBUTES.has(kv.key) || contentFamilyOf(kv.key, kv.value) !== null)) {
			list.splice(i, 1);
			changed += 1;
		} else if (kv.key === COMMAND_ATTRIBUTE) {
			const v = kv.value?.stringValue;
			if (typeof v === "string" && v.length > METADATA_COMMAND_LENGTH) {
				kv.value = { stringValue: v.slice(0, METADATA_COMMAND_LENGTH) };
				changed += 1;
			}
		}
	}
	return changed;
}

function isRootSpan(span: Record<string, unknown>): boolean {
	const parent = span.parentSpanId;
	return parent === undefined || parent === null || parent === "";
}

function narrowSpans(spans: Record<string, unknown>[], capture: CollectionLevels["contentCapture"], summary: FilterSummary): Record<string, unknown>[] {
	if (capture === "full") return spans;
	const kept: Record<string, unknown>[] = [];
	for (const span of spans) {
		const name = typeof span?.name === "string" ? span.name : "";
		// Minimal keeps session bookends only: per-event spans are children of
		// the session root.
		if (capture === "minimal" && !isRootSpan(span) && !name.startsWith(ALWAYS_KEPT_SPAN_PREFIX)) {
			summary.dropped += 1;
			continue;
		}
		let changed = stripContent(kvList(span.attributes));
		for (const event of Array.isArray(span.events) ? (span.events as Record<string, unknown>[]) : []) {
			changed += stripContent(kvList(event?.attributes));
		}
		if (changed) summary.narrowed += 1;
		kept.push(span);
	}
	return kept;
}

function narrowLogRecords(records: Record<string, unknown>[], levels: CollectionLevels, summary: FilterSummary): Record<string, unknown>[] {
	const kept: Record<string, unknown>[] = [];
	for (const record of records) {
		const attributes = kvList(record.attributes);
		const eventName =
			(typeof record.eventName === "string" && record.eventName) ||
			kvString(attributes, "event.name") ||
			(typeof (record.body as Record<string, unknown> | undefined)?.stringValue === "string"
				? ((record.body as Record<string, unknown>).stringValue as string)
				: "");
		// Collector events sent as log records get the same treatment as
		// through the events route.
		const before = kvAttrs(attributes);
		const narrowed = narrowCollectorEvent(eventName, before, levels);
		if (!narrowed) {
			summary.dropped += 1;
			continue;
		}
		if (narrowed.changed) {
			// Written back onto the record's own list: removed keys go, changed
			// string values are replaced, everything else is left as it came.
			const after = narrowed.attrs;
			record.attributes = attributes
				.filter((kv) => typeof kv?.key !== "string" || !(kv.key in before) || kv.key in after)
				.map((kv) =>
					typeof kv?.key === "string" && kv.key in before && typeof after[kv.key] === "string" && after[kv.key] !== before[kv.key]
						? { key: kv.key, value: { stringValue: after[kv.key] } }
						: kv
				);
			summary.narrowed += 1;
		}
		if (levels.contentCapture !== "full") {
			let changed = stripContent(kvList(record.attributes));
			// A vendor's prompt event carries the prompt as its body.
			if (CONTENT_ATTRIBUTES.has(eventName.split(".").pop() || "") && record.body !== undefined) {
				delete record.body;
				changed += 1;
			}
			if (changed) summary.narrowed += 1;
		}
		kept.push(record);
	}
	return kept;
}

/**
 * Narrows a decoded OTLP export request in place: each resource's records get
 * the levels of the person the resource (or, for spans, the span) names.
 * Returns what was taken out; the request is ready to write or re-encode.
 */
export function narrowOtlpRequest(
	signal: "traces" | "logs" | "metrics",
	request: Record<string, unknown>,
	levelsFor: PeopleLevels
): FilterSummary {
	const summary: FilterSummary = { dropped: 0, narrowed: 0 };
	if (signal === "metrics") return summary;
	const listKey = signal === "traces" ? "resourceSpans" : "resourceLogs";
	const scopeKey = signal === "traces" ? "scopeSpans" : "scopeLogs";
	const itemKey = signal === "traces" ? "spans" : "logRecords";

	for (const resourceEntry of Array.isArray(request[listKey]) ? (request[listKey] as Record<string, unknown>[]) : []) {
		const resourceAttrs = kvList(asAttrs(resourceEntry?.resource).attributes);
		const resourceNames = namesIn(kvAttrs(resourceAttrs));
		if (levelsFor(resourceNames).contentCapture !== "full") stripContent(resourceAttrs);

		for (const scope of Array.isArray(resourceEntry?.[scopeKey]) ? (resourceEntry[scopeKey] as Record<string, unknown>[]) : []) {
			const items = Array.isArray(scope?.[itemKey]) ? (scope[itemKey] as Record<string, unknown>[]) : [];
			if (signal === "traces") {
				// Group by person: a span may name someone the resource does not.
				const out: Record<string, unknown>[] = [];
				for (const span of items) {
					const own = namesIn(kvAttrs(kvList(span?.attributes)));
					const levels = levelsFor([...resourceNames, ...own]);
					// SHIELD: NVIDIA OpenShell — a sandbox's decisions name the hosts
					// it reached: kept only while the person's network collection
					// is on, as the collector reads them only then.
					if (levels.network === "off" && typeof span?.name === "string" && span.name.startsWith(OPENSHELL_SPAN_PREFIX)) {
						summary.dropped += 1;
						continue;
					}
					out.push(...narrowSpans([span], levels.contentCapture, summary));
				}
				scope[itemKey] = out;
			} else {
				const out: Record<string, unknown>[] = [];
				for (const record of items) {
					const own = namesIn(kvAttrs(kvList(record?.attributes)));
					out.push(...narrowLogRecords([record], levelsFor([...resourceNames, ...own]), summary));
				}
				scope[itemKey] = out;
			}
		}
	}
	return summary;
}
