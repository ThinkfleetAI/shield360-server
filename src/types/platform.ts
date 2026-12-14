import type { GenerationHealthChip } from "@/lib/platform/generation-health/classify";

export type OPERATION_TYPE = "llm" | "vectordb";

/**
 * Server-resolved description of an agent version used to scope analytics
 * to a single version's traffic. Hybrid mode: traces emitted by SDKs that
 * stamp `shield360.agent.version_hash` are matched by attribute, older traces
 * are matched by the version's [first_seen, last_seen] window so historical
 * data still resolves.
 */
export interface VersionFilter {
	versionHash: string;
	firstSeen: string;
	lastSeen: string;
	hasAttributeSpans: boolean;
}

export type FilterWhereConditionType = {
	timeLimit: {
		start: Date | string;
		end: Date | string;
		type: string;
	};
	offset?: number;
	limit?: number;
	selectedConfig?: Partial<{
		providers: string[];
		maxCost: number;
		models: string[];
		traceTypes: string[];
		applicationNames: string[];
		serviceNames: string[];
		/** UI ComboDropdown key — same semantics as serviceNames for ServiceName WHERE. */
		services: string[];
		spanNames: string[];
		environments: string[];
		customFilters: { attributeType: string; key: string; value: string }[];
		/**
		 * Truncation / refusal / empty-completion / silent-model-swap chips.
		 * ClickHouse evaluates this in SQL; other trace adapters sample full
		 * traces and apply the same classifier.
		 */
		generationHealth: GenerationHealthChip[];
		/**
		 * Stuck-agent loop chip. ClickHouse groups tool spans by conversation
		 * / session / trace; other adapters sample full traces and apply the
		 * same classifier.
		 */
		agentLoop: boolean;
		/**
		 * Version filter for agent-scoped views. When set, queries are scoped
		 * to spans matching the version's hash attribute and/or the version's
		 * first_seen/last_seen window (hybrid mode handles spans emitted by
		 * SDKs that don't yet stamp `shield360.agent.version_hash`).
		 */
		versionFilter: VersionFilter;
		// SHIELD: traces explorer — OK and/or errors, and bounds on a span's duration.
		statuses: ("ok" | "error")[];
		durationMs: { minMs?: number; maxMs?: number };
		// SHIELD: shared filter bar — field/operator/values clauses (lib/platform/filter-query).
		filterClauses: import("@/lib/platform/filter-query/model").FilterClause[];
	}>;
	notOrEmpty?: { key: string }[];
	notEmpty?: { key: string }[];
	statusCode?: string[];
	operationType?: OPERATION_TYPE;
};
