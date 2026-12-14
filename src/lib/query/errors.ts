import getMessage from "@/constants/messages";

// SHIELD: query engine — why a query was refused, as an HTTP answer.
//
// Every refusal names what was wrong in words a person can act on: the PromQL
// feature that is not supported, the limit that was hit, the source the
// caller does not hold. Nothing here ever carries engine (ClickHouse) text.

export type QueryErrorCode =
	| "malformed"
	| "parse"
	| "unsupported"
	| "unknown_source"
	| "source_refused"
	| "limit"
	| "rate_limited"
	| "formula"
	| "unavailable";

export class QueryError extends Error {
	constructor(
		readonly status: 400 | 402 | 403 | 429 | 503,
		readonly code: QueryErrorCode,
		message: string,
		/** Which named query or formula it came from ("A"), when known. */
		readonly ref?: string
	) {
		super(message);
		this.name = "QueryError";
	}

	withRef(ref: string): QueryError {
		return this.ref ? this : new QueryError(this.status, this.code, this.message, ref);
	}
}

const m = () => getMessage();

export const unsupported = (feature: string) => new QueryError(400, "unsupported", m().QUERY_UNSUPPORTED(feature));
export const parseError = (detail: string) => new QueryError(400, "parse", m().QUERY_PARSE_ERROR(detail));
export const limitError = (message: string) => new QueryError(400, "limit", message);

export function isQueryError(err: unknown): err is QueryError {
	return err instanceof QueryError;
}
