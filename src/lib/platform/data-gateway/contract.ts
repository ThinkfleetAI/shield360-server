import { AGGREGATE_FNS, DATA_CLASSES, FILTER_OPS, IDENTIFIER, LIMITS, MASK_METHODS } from "./types";

// SHIELD: agent data gateway — the data.query contract, version 1.
//
// What an agent may send to data.query and what it gets back, frozen as
// version 1. The contract test (__tests__/lib/platform/data-gateway/
// contract.test.ts) pins every list below, so a change here is deliberate:
//
//   - additive changes stay in v1: a new optional request key, a new receipt
//     field, a new reason code, a new mask method
//   - anything else is breaking and ships as a new version (a removed or
//     renamed key, a new required key, a changed type or meaning, a removed or
//     renamed data class, reason code or outcome); v1 stays supported for at
//     least 12 months after that version ships
//
// A request may carry `version`; without it, it is read as version 1, which is
// what every agent sent before the contract was versioned. Any other version
// is refused with the reason code `unsupported_version`. Every receipt and
// every answer carries `contractVersion`.
//
// Kept free of server imports so the screens and the docs test can use it.

/** The data.query contract version this gateway speaks. */
export const DATA_QUERY_CONTRACT_VERSION = 1 as const;
export type DataQueryContractVersion = typeof DATA_QUERY_CONTRACT_VERSION;

/** Every version a request may name. */
export const SUPPORTED_CONTRACT_VERSIONS: readonly number[] = [DATA_QUERY_CONTRACT_VERSION];

/** v1: the keys a request may carry. Any other key is refused (`unknown_keys`). */
export const DATA_QUERY_V1_REQUEST_KEYS = ["version", "table", "purpose", "fields", "filters", "limit", "aggregate"] as const;

/** v1: the keys a request must carry. */
export const DATA_QUERY_V1_REQUIRED_KEYS = ["table", "purpose"] as const;

/** v1: the keys of a data.query answer. */
export const DATA_QUERY_V1_RESULT_KEYS = ["contractVersion", "rows", "receipt"] as const;

/** v1: the fields of every receipt, allowed or refused. */
export const DATA_QUERY_V1_RECEIPT_FIELDS = [
	"contractVersion",
	"authorization",
	"purpose",
	"table",
	"clear",
	"masked",
	"denied",
	"rowFilter",
	"limit",
	"aggregate",
	"rowCount",
	"outcome",
	"reason",
	"reasonCode",
	"recordId",
] as const;

/** v1: a receipt's outcome. */
export const DATA_QUERY_V1_OUTCOMES = ["ok", "denied", "error"] as const;
export type DataQueryOutcome = (typeof DATA_QUERY_V1_OUTCOMES)[number];

/** v1: the data classes, least to most sensitive. */
export const DATA_QUERY_V1_DATA_CLASSES = DATA_CLASSES;

/** v1: filter operators, aggregate functions and mask methods. */
export const DATA_QUERY_V1_FILTER_OPS = FILTER_OPS;
export const DATA_QUERY_V1_AGGREGATE_FNS = AGGREGATE_FNS;
export const DATA_QUERY_V1_MASK_METHODS = MASK_METHODS;

/**
 * v1: why a query was refused or failed, as `receipt.reasonCode`. The
 * `reason` beside it is for people and may be reworded; the code is the
 * contract. `null` when the outcome is `ok`.
 */
export const DATA_QUERY_V1_REASON_CODES = [
	// The request's shape.
	"not_object",
	"unsupported_version",
	"unknown_keys",
	"table_required",
	"purpose_required",
	"invalid_fields",
	"invalid_filter",
	"invalid_limit",
	"invalid_aggregate",
	// The caller's authorizations and the dictionary.
	"no_authorization",
	"purpose_not_authorized",
	"table_not_authorized",
	"table_not_in_dictionary",
	// The rules the gateway enforces.
	"filter_not_clear",
	"invalid_filter_value",
	"row_filter_misconfigured",
	"group_not_clear",
	"aggregate_field_denied",
	"aggregate_field_not_numeric",
	"masked_min_max",
	"aggregates_only",
	"no_fields_allowed",
	// The run.
	"agent_authorization_denied",
	"rate_limited",
	"source_error",
] as const;
export type DataQueryReasonCode = (typeof DATA_QUERY_V1_REASON_CODES)[number];

/** v1: why one field was left out of an answer, as `receipt.denied[].code`. */
export const DATA_QUERY_V1_FIELD_DENIAL_CODES = ["not_in_dictionary", "type_not_offered", "denied_field", "never_released", "class_not_allowed"] as const;
export type FieldDenialCode = (typeof DATA_QUERY_V1_FIELD_DENIAL_CODES)[number];

/**
 * The contract version a request names: 1 when it names none, the version
 * when this gateway speaks it, otherwise a refusal naming what was asked for.
 */
export function requestedContractVersion(raw: Record<string, unknown>): { ok: true; version: DataQueryContractVersion } | { ok: false; asked: string } {
	if (raw.version === undefined) return { ok: true, version: DATA_QUERY_CONTRACT_VERSION };
	if (typeof raw.version === "number" && SUPPORTED_CONTRACT_VERSIONS.includes(raw.version)) return { ok: true, version: DATA_QUERY_CONTRACT_VERSION };
	return { ok: false, asked: String(typeof raw.version === "object" ? JSON.stringify(raw.version) : raw.version).slice(0, 20) };
}

// ---------------------------------------------------------------- JSON Schema

const IDENTIFIER_PATTERN = IDENTIFIER.source;

/** v1: the properties of a request. Also the data.query tool's inputSchema on the MCP gateway. */
export const DATA_QUERY_V1_REQUEST_PROPERTIES: Record<(typeof DATA_QUERY_V1_REQUEST_KEYS)[number], Record<string, unknown>> = {
	version: {
		type: "integer",
		enum: [DATA_QUERY_CONTRACT_VERSION],
		description: `The data.query contract version. Omit for ${DATA_QUERY_CONTRACT_VERSION}; any other version is refused.`,
	},
	table: { type: "string", pattern: IDENTIFIER_PATTERN, description: "A table from data.describe." },
	purpose: { type: "string", minLength: 1, description: "Why you need the data; must be one of your authorized purposes." },
	fields: {
		type: "array",
		maxItems: LIMITS.fieldsPerQuery,
		items: { type: "string", pattern: IDENTIFIER_PATTERN },
		description: "Fields to return. Omit for every field you may see.",
	},
	filters: {
		type: "array",
		maxItems: LIMITS.filtersPerQuery,
		items: {
			type: "object",
			properties: {
				field: { type: "string", pattern: IDENTIFIER_PATTERN },
				op: { type: "string", enum: [...FILTER_OPS] },
				value: {
					description: "A string, number or boolean; a list for 'in'.",
					anyOf: [
						{ type: "string" },
						{ type: "number" },
						{ type: "boolean" },
						{ type: "array", minItems: 1, maxItems: LIMITS.inValues, items: { anyOf: [{ type: "string" }, { type: "number" }] } },
					],
				},
			},
			required: ["field", "op", "value"],
		},
	},
	limit: { type: "integer", minimum: 1, description: `Rows to return (capped by your authorization, at most ${LIMITS.maxRows}).` },
	aggregate: {
		type: "object",
		description: "Ask for totals instead of rows.",
		properties: {
			groupBy: { type: "array", maxItems: LIMITS.groupBy, items: { type: "string", pattern: IDENTIFIER_PATTERN } },
			metrics: {
				type: "array",
				minItems: 1,
				maxItems: LIMITS.metrics,
				items: {
					type: "object",
					properties: { fn: { type: "string", enum: [...AGGREGATE_FNS] }, field: { type: "string", pattern: IDENTIFIER_PATTERN } },
					required: ["fn"],
				},
			},
		},
		required: ["metrics"],
	},
};

const SCHEMA_DRAFT = "https://json-schema.org/draft/2020-12/schema";
/** Schema ids name the contract; the schemas themselves are served by GET /api/data-gateway/contract. */
const SCHEMA_ID = (part: string) => `urn:shield360:data-query:v1:${part}`;

/** v1: a data.query request. */
export const DATA_QUERY_V1_REQUEST_SCHEMA = {
	$schema: SCHEMA_DRAFT,
	$id: SCHEMA_ID("request"),
	title: "data.query request (contract v1)",
	type: "object",
	properties: DATA_QUERY_V1_REQUEST_PROPERTIES,
	required: [...DATA_QUERY_V1_REQUIRED_KEYS],
	additionalProperties: false,
} as const;

const nameList = { type: "array", items: { type: "string" } };

/** v1: the governance receipt. */
export const DATA_QUERY_V1_RECEIPT_SCHEMA = {
	$schema: SCHEMA_DRAFT,
	$id: SCHEMA_ID("receipt"),
	title: "data.query receipt (contract v1)",
	type: "object",
	properties: {
		contractVersion: { const: DATA_QUERY_CONTRACT_VERSION },
		authorization: { type: ["string", "null"], description: "The authorization the query was read under." },
		purpose: { type: "string" },
		table: { type: "string" },
		clear: { ...nameList, description: "Fields returned as is." },
		masked: {
			type: "array",
			items: {
				type: "object",
				properties: { field: { type: "string" }, dataClass: { enum: [...DATA_CLASSES] }, method: { enum: [...MASK_METHODS] } },
				required: ["field", "dataClass", "method"],
			},
		},
		denied: {
			type: "array",
			items: {
				type: "object",
				properties: { field: { type: "string" }, reason: { type: "string" }, code: { enum: [...DATA_QUERY_V1_FIELD_DENIAL_CODES] } },
				required: ["field", "reason", "code"],
			},
		},
		rowFilter: { type: ["string", "null"], description: "The authorization's row filter, when one applied." },
		limit: {
			type: "object",
			properties: {
				requested: { type: ["integer", "null"] },
				applied: { type: "integer" },
				max: { type: "integer" },
				authorized: { type: "integer" },
			},
			required: ["requested", "applied", "max"],
		},
		aggregate: {
			type: ["object", "null"],
			properties: { suppressedGroups: { type: "integer" }, minGroupSize: { type: "integer" } },
			required: ["suppressedGroups", "minGroupSize"],
		},
		rowCount: { type: "integer", minimum: 0 },
		outcome: { enum: [...DATA_QUERY_V1_OUTCOMES] },
		reason: { type: "string", description: "Why, in words; may be reworded. Empty when the outcome is ok." },
		reasonCode: { enum: [...DATA_QUERY_V1_REASON_CODES, null], description: "Why, as a code; null when the outcome is ok." },
		recordId: { type: ["string", "null"], description: "The access record this call left." },
	},
	required: [...DATA_QUERY_V1_RECEIPT_FIELDS],
} as const;

/** v1: a data.query answer. */
export const DATA_QUERY_V1_RESULT_SCHEMA = {
	$schema: SCHEMA_DRAFT,
	$id: SCHEMA_ID("result"),
	title: "data.query result (contract v1)",
	type: "object",
	properties: {
		contractVersion: { const: DATA_QUERY_CONTRACT_VERSION },
		rows: { type: "array", items: { type: "object" } },
		receipt: { type: "object", properties: DATA_QUERY_V1_RECEIPT_SCHEMA.properties, required: DATA_QUERY_V1_RECEIPT_SCHEMA.required },
	},
	required: [...DATA_QUERY_V1_RESULT_KEYS],
} as const;

/** Everything a client needs to speak data.query v1, as served by GET /api/data-gateway/contract. */
export function dataQueryContract() {
	return {
		tool: "data.query",
		contractVersion: DATA_QUERY_CONTRACT_VERSION,
		supportedVersions: [...SUPPORTED_CONTRACT_VERSIONS],
		dataClasses: [...DATA_QUERY_V1_DATA_CLASSES],
		filterOps: [...DATA_QUERY_V1_FILTER_OPS],
		aggregateFns: [...DATA_QUERY_V1_AGGREGATE_FNS],
		maskMethods: [...DATA_QUERY_V1_MASK_METHODS],
		outcomes: [...DATA_QUERY_V1_OUTCOMES],
		reasonCodes: [...DATA_QUERY_V1_REASON_CODES],
		fieldDenialCodes: [...DATA_QUERY_V1_FIELD_DENIAL_CODES],
		schemas: { request: DATA_QUERY_V1_REQUEST_SCHEMA, receipt: DATA_QUERY_V1_RECEIPT_SCHEMA, result: DATA_QUERY_V1_RESULT_SCHEMA },
	};
}
