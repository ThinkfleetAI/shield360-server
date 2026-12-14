import { parseQuery, QueryError, type QueryNode } from "@/lib/platform/compliance/ediscovery/query";
import type { SensitiveKind } from "@/lib/platform/retention/sensitive";

// SHIELD: eDiscovery — what a search in a case asks for, read from a request
// body and checked before anything runs. Pure and client-safe.

export type Custodian = { type: "person" | "computer"; name: string };

export type SearchCriteria = {
	/** The keyword query as typed (query.ts). */
	query: string;
	custodians: Custodian[];
	from?: string;
	to?: string;
	/** Source ids (sources.ts); none means every source. */
	sources: string[];
	/** Sensitive data kinds a record must mention (any of them). */
	sensitiveTypes: SensitiveKind[];
	/** The case's holds to search; none means all of them. */
	holdIds: string[];
};

export type ParsedCriteria = SearchCriteria & { tree: QueryNode | null };

/** The kinds a guard, the proxy or ingest masks a value as (lib/platform/retention/sensitive.ts). */
export const SENSITIVE_TYPES: readonly SensitiveKind[] = Object.freeze([
	"api_key",
	"private_key",
	"password",
	"connection_string",
	"token",
	"cloud_credential",
	"ssn",
	"payment_card",
	"iban",
	"email",
	"phone",
	"ip_address",
]);

export const ID_PATTERN = /^[a-z0-9]{10,40}$/;
const SOURCE_ID = /^[a-z0-9_.-]{1,80}$/;
const MAX_CUSTODIANS = 100;

export type CriteriaError =
	| "query_too_long"
	| "query_too_many_terms"
	| "query_term_too_long"
	| "query_unbalanced"
	| "query_dangling_operator"
	| "query_too_deep"
	| "query_empty_phrase"
	| "bad_date"
	| "bad_range"
	| "bad_source"
	| "bad_sensitive_type"
	| "bad_hold"
	| "too_many_custodians"
	| "empty";

/**
 * Reads search criteria. `knownSources` is the source ids that may be asked
 * for. A search must narrow by something: a query, a custodian, a period or a
 * sensitive type — an empty one is refused rather than return everything.
 */
export function parseCriteria(body: unknown, knownSources: readonly string[]): [CriteriaError, null] | [null, ParsedCriteria] {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const query = typeof raw.query === "string" ? raw.query.trim() : "";
	let tree: QueryNode | null = null;
	try {
		tree = parseQuery(query);
	} catch (err) {
		if (err instanceof QueryError) return [`query_${err.code}` as CriteriaError, null];
		throw err;
	}

	const custodians: Custodian[] = [];
	const seen = new Set<string>();
	for (const c of Array.isArray(raw.custodians) ? raw.custodians : []) {
		const type = (c as Custodian)?.type;
		const name = typeof (c as Custodian)?.name === "string" ? (c as Custodian).name.trim().slice(0, 256) : "";
		if ((type !== "person" && type !== "computer") || !name || seen.has(`${type}:${name}`)) continue;
		seen.add(`${type}:${name}`);
		custodians.push({ type, name });
	}
	if (custodians.length > MAX_CUSTODIANS) return ["too_many_custodians", null];

	const date = (v: unknown): string | undefined | null => {
		if (v === undefined || v === null || v === "") return undefined;
		if (typeof v !== "string") return null;
		const d = new Date(v);
		return Number.isNaN(d.getTime()) ? null : d.toISOString();
	};
	const from = date(raw.from);
	const to = date(raw.to);
	if (from === null || to === null) return ["bad_date", null];
	if (from && to && from > to) return ["bad_range", null];

	const list = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === "string"))) : []);
	const sources = list(raw.sources);
	if (sources.some((s) => !SOURCE_ID.test(s) || !knownSources.includes(s))) return ["bad_source", null];
	const sensitiveTypes = list(raw.sensitiveTypes);
	if (sensitiveTypes.some((s) => !SENSITIVE_TYPES.includes(s as SensitiveKind))) return ["bad_sensitive_type", null];
	const holdIds = list(raw.holdIds);
	if (holdIds.some((h) => !ID_PATTERN.test(h))) return ["bad_hold", null];

	if (!tree && !custodians.length && !from && !to && !sensitiveTypes.length) return ["empty", null];
	return [null, { query, tree, custodians, from, to, sources, sensitiveTypes: sensitiveTypes as SensitiveKind[], holdIds }];
}

/** What is kept of a search: the criteria without the parsed tree. */
export function storedCriteria(c: ParsedCriteria): SearchCriteria {
	const { tree: _tree, ...rest } = c;
	return rest;
}
