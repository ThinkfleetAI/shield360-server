import { COLLECTOR_SCHEMA, INGESTED_AT_COLUMN } from "@/lib/platform/collector/schema";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import getMessage from "@/constants/messages";

// Everything a legal hold keeps about a custodian.
//
// A hold used to copy the collector's tables and nothing else: what a person's
// machine reported about apps, sites, usage and guard decisions. It did not
// copy the one place that records what an AI agent actually did under that
// person's account — the coding-agent session spans, and the SDK spans of apps
// attributed to them — because those live in the OpenTelemetry tables, keyed
// by attributes rather than by a user_name column. For eDiscovery that is the
// record that matters most, and it was the one a hold would let expire.
//
// Each source here says how to find a custodian in it and how to date its
// rows. The copy in legal-holds.ts is the same INSERT … SELECT for every one.

export type HoldSource = {
	table: string;
	/** What a reviewer calls it. */
	label: string;
	/** The column a hold's date range applies to. */
	timeColumn: string;
	/** The column an incremental run reads by, with the overlap it needs. */
	arrival: { column: string; overlapMs: number };
	/** How the copied record names its tenant: a column, or the hold's own. */
	tenant: "column" | "hold";
	/** Expressions for the identity columns of the copied record. */
	userName: string;
	hostName: string;
	/** SQL matching the custodians; `people` and `computers` are already quoted literals. */
	predicate(people: string[], computers: string[]): string;
};

const HOUR = 3600_000;

function inList(expr: string, values: string[]): string | null {
	return values.length ? `${expr} IN (${values.join(", ")})` : null;
}

/** A custodian's name, as it would appear in each identity attribute a span carries. */
export function traceIdentityPredicate(people: string[], computers: string[]): string {
	const lowered = people.map((p) => `lower(${p})`);
	const who = [
		inList("lower(ResourceAttributes['coding_agent.os_user'])", lowered),
		inList("lower(ResourceAttributes['gen_ai.user.name'])", lowered),
		inList("lower(SpanAttributes['gen_ai.user.name'])", lowered),
		inList("lower(ResourceAttributes['user.email'])", lowered),
		inList("lower(SpanAttributes['user.email'])", lowered),
		// An email-shaped identity from an older CLI matches on its local part,
		// which is what the OS user usually is.
		inList("splitByChar('@', lower(ResourceAttributes['gen_ai.user.name']))[1]", lowered),
		inList("splitByChar('@', lower(ResourceAttributes['user.email']))[1]", lowered),
		inList("ResourceAttributes['host.name']", computers),
	].filter(Boolean);
	return who.length ? `(${who.join(" OR ")})` : "(0)";
}

/** The identity a copied span is filed under. */
export const TRACE_USER_NAME =
	"coalesce(nullIf(ResourceAttributes['coding_agent.os_user'], ''), nullIf(ResourceAttributes['gen_ai.user.name'], ''), nullIf(SpanAttributes['gen_ai.user.name'], ''), nullIf(ResourceAttributes['user.email'], ''), '')";
export const TRACE_HOST_NAME = "ResourceAttributes['host.name']";

export const TRACES_SOURCE_LABEL = "AI sessions and traces";

/**
 * SHIELD: interaction records — every prompt a person submitted to an AI site,
 * with its prompt and response text where the organisation stores it. A hold
 * copies the record whole, so held text outlives the table's 90-day content TTL.
 */
const COLLECTOR_LABELS: Record<string, () => string> = {
	[COLLECTOR_TABLES.aiInteractions]: () => getMessage().AI_INTERACTIONS_SOURCE_LABEL,
};

const collectorSources: HoldSource[] = COLLECTOR_SCHEMA.map((schema) => ({
	table: schema.table,
	label: COLLECTOR_LABELS[schema.table]?.() ?? schema.table,
	timeColumn: schema.ttl.column,
	arrival: { column: INGESTED_AT_COLUMN, overlapMs: HOUR },
	tenant: "column",
	userName: "user_name",
	hostName: "host_name",
	predicate: (people, computers) => {
		const who = [inList("user_name", people), inList("host_name", computers)].filter(Boolean);
		return who.length ? `(${who.join(" OR ")})` : "(0)";
	},
}));

/**
 * The spans: coding-agent sessions (every turn, tool call, edit, commit and
 * PR) and SDK spans of applications attributed to the person. A hook can
 * flush a session's spans well after they happened, so the incremental read
 * looks a day back rather than an hour.
 */
export const tracesSource: HoldSource = {
	table: OTEL_TABLES.traces,
	label: TRACES_SOURCE_LABEL,
	timeColumn: "Timestamp",
	arrival: { column: "Timestamp", overlapMs: 24 * HOUR },
	tenant: "hold",
	userName: TRACE_USER_NAME,
	hostName: TRACE_HOST_NAME,
	predicate: traceIdentityPredicate,
};

export const PROVENANCE_SOURCE_LABEL = "AI agent actions (provenance)";

/**
 * SHIELD: eDiscovery — activity provenance: one record per action an AI agent
 * took (a command, an edit, a request), filed under the person it acted for
 * and the computer it ran on. Kept seven years, but a hold keeps it longer.
 */
export const provenanceSource: HoldSource = {
	table: PROVENANCE_TABLE,
	label: PROVENANCE_SOURCE_LABEL,
	timeColumn: "occurred_at",
	arrival: { column: INGESTED_AT_COLUMN, overlapMs: HOUR },
	tenant: "column",
	userName: "if(person != '', person, os_user)",
	hostName: "host_name",
	predicate: (people, computers) => {
		const lowered = people.map((p) => `lower(${p})`);
		const who = [
			inList("lower(person)", lowered),
			inList("lower(os_user)", lowered),
			inList("lower(initiating_human)", lowered),
			inList("host_name", computers),
		].filter(Boolean);
		return who.length ? `(${who.join(" OR ")})` : "(0)";
	},
};

/** Every source a hold covers, collector tables first. */
export const HOLD_SOURCES: HoldSource[] = [...collectorSources, tracesSource, provenanceSource];

/** What a reviewer calls a source in the held-record counts and exports. */
export function holdSourceLabel(table: string): string {
	return HOLD_SOURCES.find((s) => s.table === table)?.label ?? table;
}
