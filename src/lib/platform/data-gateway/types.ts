// SHIELD: agent data gateway — the shapes. What data.query accepts and
// answers is frozen as contract version 1: see contract.ts.
//
// An ABAP-style governed data layer for AI agents:
//
//   data dictionary        the tables of the environment's own connected
//                          database an administrator brought in, each column
//                          tagged with a data class and the table with an owner
//   authorization object   which agent may read which data classes, for which
//                          purposes, from which tables, clear or masked, with
//                          denied fields, an optional row filter and a row cap
//   governed query         one constrained query shape (table, fields,
//                          filters, limit, optional aggregate) — never SQL —
//                          checked against both, run read-only and
//                          parameterised, masked before it leaves Shield360
//   receipt + record       what was returned clear, masked or denied and why;
//                          every call leaves an access record with field
//                          names and counts, never a value
//
// Kept free of server imports so the screens can use it too.

import type { DataQueryContractVersion, DataQueryOutcome, DataQueryReasonCode, FieldDenialCode } from "./contract";

export const DATA_CLASSES = ["public", "internal", "customer", "pii", "financial", "secret"] as const;
export type DataClass = (typeof DATA_CLASSES)[number];

/** Classes an authorization may never release, clear or masked. */
export const NEVER_RELEASED: readonly DataClass[] = ["secret"];

/** What a new authorization allows until someone widens it: PII and financial data stay denied. */
export const DEFAULT_CLEAR_CLASSES: DataClass[] = ["public", "internal"];

export const FILTER_OPS = ["eq", "neq", "gt", "gte", "lt", "lte", "in"] as const;
export type FilterOp = (typeof FILTER_OPS)[number];

export const AGGREGATE_FNS = ["count", "sum", "avg", "min", "max"] as const;
export type AggregateFn = (typeof AGGREGATE_FNS)[number];

/** How a column's values compare and mask: by its storage type. */
export type ColumnKind = "string" | "number" | "date" | "bool" | "unsupported";

export const LIMITS = {
	/** Most rows any authorization may allow in one answer. */
	maxRows: 200,
	/** The try-it panel never shows more than this, whatever the authorization says. */
	tryItMaxRows: 25,
	fieldsPerQuery: 50,
	filtersPerQuery: 10,
	inValues: 50,
	filterValueChars: 200,
	groupBy: 5,
	metrics: 5,
	/** Groups smaller than this are left out of an aggregate answer. */
	minGroupSize: 3,
	purposeChars: 100,
	purposes: 20,
	tablesPerDictionary: 100,
	columnsPerTable: 300,
	descriptionChars: 500,
	ownerChars: 200,
	nameChars: 100,
	/** Governed queries per agent (or person, in try-it) per minute. */
	queriesPerMinute: 30,
	/** Seconds a governed query may run. */
	queryTimeoutSeconds: 10,
	/** Most access records one export of the access log carries, newest first. */
	accessExportRecords: 10_000,
} as const;

export type DictionaryColumn = {
	name: string;
	/** The column's type as the database reports it. */
	type: string;
	dataClass: DataClass;
	/** What the name suggested at import; kept so the screen can show it. */
	suggestedClass: DataClass | null;
	/** An administrator confirmed or set the class. */
	confirmed: boolean;
	description: string;
};

export type DictionaryTable = {
	id: string;
	tableName: string;
	description: string;
	owner: string;
	columns: DictionaryColumn[];
	updatedAt: string | null;
};

export type RowFilter = { table: string; column: string; value: string };

export type Authorization = {
	id: string;
	name: string;
	principalType: "agent";
	agentId: string;
	agentName?: string;
	purposes: string[];
	tables: string[];
	clearClasses: DataClass[];
	maskedClasses: DataClass[];
	deniedFields: string[];
	rowFilter: RowFilter | null;
	maxRows: number;
	aggregateOnly: boolean;
	enabled: boolean;
	updatedAt: string | null;
};

export type QueryFilter = { field: string; op: FilterOp; value: string | number | boolean | (string | number)[] };
export type QueryMetric = { fn: AggregateFn; field?: string };

/** The one query shape an agent may send (contract v1). */
export type GovernedQuery = {
	/** The contract version; absent means 1. */
	version?: DataQueryContractVersion;
	table: string;
	fields?: string[];
	filters?: QueryFilter[];
	limit?: number;
	purpose: string;
	aggregate?: { groupBy?: string[]; metrics: QueryMetric[] };
};

export const MASK_METHODS = ["email", "phone", "card", "national_id", "name", "bucket", "partial", "aggregated"] as const;
export type MaskMethod = (typeof MASK_METHODS)[number];

/** The governance receipt (contract v1): every answer carries one, refusals too. */
export type Receipt = {
	contractVersion: DataQueryContractVersion;
	authorization: string | null;
	purpose: string;
	table: string;
	clear: string[];
	masked: { field: string; dataClass: DataClass; method: MaskMethod }[];
	denied: { field: string; reason: string; code: FieldDenialCode }[];
	rowFilter: string | null;
	/** max: the cap applied (the authorization's, lowered on Try it); authorized: the authorization's own maximum. */
	limit: { requested: number | null; applied: number; max: number; authorized?: number };
	aggregate: { suppressedGroups: number; minGroupSize: number } | null;
	rowCount: number;
	outcome: DataQueryOutcome;
	/** Why, in words; may be reworded. Empty when the outcome is ok. */
	reason: string;
	/** Why, as a stable code; null when the outcome is ok. */
	reasonCode: DataQueryReasonCode | null;
	recordId: string | null;
};

export type QueryAnswer = { contractVersion: DataQueryContractVersion; rows: Record<string, unknown>[]; receipt: Receipt };

export type AccessRecord = {
	id: string;
	principalId: string;
	principalName: string;
	channel: string;
	purpose: string;
	tableName: string;
	fieldsClear: string[];
	fieldsMasked: string[];
	fieldsDenied: string[];
	filterFields: string[];
	aggregate: boolean;
	rowCount: number;
	outcome: string;
	reason: string;
	durationMs: number;
	createdAt: string;
};

/** One access record in full, for its detail view: still names and counts only. */
export type AccessRecordDetail = AccessRecord & {
	authorizationId: string | null;
	/** The authorization's current name; null when it has been removed since. */
	authorizationName: string | null;
	/** The person who ran a Try it query, as Shield360 knows them. */
	runBy: string | null;
};

export const isDataClass = (value: unknown): value is DataClass =>
	typeof value === "string" && (DATA_CLASSES as readonly string[]).includes(value);

/** Table and column names the gateway will put in a query: plain identifiers only. */
export const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const isIdentifier = (value: unknown): value is string => typeof value === "string" && IDENTIFIER.test(value);
