// Where a caller acts: kept apart from context.ts so library code can scope
// its queries without pulling in the session stack.

export type AgentTestsContext = {
	organisationId: string;
	projectId: string;
	/** The database config (tenant) the caller acts in. */
	databaseConfigId: string;
	/** The session user, or the API key's creator. */
	userId: string | null;
	via: "session" | "apiKey";
};

/** Where a row must belong for this caller to see or change it. */
export function scopeOf(context: AgentTestsContext) {
	return { organisationId: context.organisationId, projectId: context.projectId, databaseConfigId: context.databaseConfigId };
}
