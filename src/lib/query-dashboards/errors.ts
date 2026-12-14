// SHIELD: query dashboards — why a dashboard request was refused, as an HTTP
// status and words a person can act on. Pure.

export type QueryDashboardErrorCode = "malformed" | "definition" | "panel" | "variables" | "not_found" | "conflict" | "workspace" | "limit";

export class QueryDashboardError extends Error {
	constructor(
		readonly status: 400 | 403 | 404 | 409 | 413,
		readonly code: QueryDashboardErrorCode,
		message: string,
		/** The panel (its id) a definition error came from, when known. */
		readonly panel?: string
	) {
		super(message);
		this.name = "QueryDashboardError";
	}
}

export const isQueryDashboardError = (err: unknown): err is QueryDashboardError => err instanceof QueryDashboardError;
