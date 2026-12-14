/**
 * Memory connector contract.
 *
 * Memory adapters are the category-specific runtime behind `category: "memory"`
 * connector instances. Vendors implement only the operations their
 * `capabilities()` advertise; the rest throw `UnsupportedMemoryCapabilityError`
 * so product surfaces can gate honestly instead of guessing.
 */

import type { ConnectorHealthResult, ConnectorRuntime } from "../types";
import type { AuthStyle, FieldDef } from "../datasource/types";

export interface MemoryCapabilities {
	add: boolean;
	search: boolean;
	get: boolean;
	list: boolean;
	update: boolean;
	delete: boolean;
	feedback: boolean;
	/**
	 * The vendor assembles a ready-to-inject context block itself
	 * (`buildContext()`). Absent means no: `buildMemoryContext()` then builds
	 * one from search or list results, so every connector can feed an agent.
	 */
	buildContext?: boolean;
	/**
	 * A `userId` on search, list and `buildContext()` narrows the result to
	 * that person's memories — enforced by the vendor or by the adapter, never
	 * ignored. Absent means no: the vendor has no notion of a person (Claude
	 * memory stores are per store), so per-person delivery must refuse it
	 * rather than hand one person the whole store.
	 */
	filtersByUser?: boolean;
}

export const MEMORY_FEEDBACK_RATINGS = [
	"positive",
	"negative",
	"very_negative",
] as const;

export const MEMORY_CONTENT_MAX = 20_000;
export const MEMORY_METADATA_JSON_MAX = 4_000;

export type MemoryFeedbackRating = (typeof MEMORY_FEEDBACK_RATINGS)[number];

export interface MemoryFeedback {
	rating?: MemoryFeedbackRating;
	reason?: string;
}

export interface MemoryFeedbackInput {
	rating: MemoryFeedbackRating | null;
	reason?: string | null;
}

export function isMemoryFeedbackRating(
	value: unknown
): value is MemoryFeedbackRating {
	return MEMORY_FEEDBACK_RATINGS.includes(value as MemoryFeedbackRating);
}

export interface MemoryMessage {
	role: string;
	content: string;
}

export interface MemoryHistoryEvent {
	id?: string;
	event: string;
	input?: MemoryMessage[];
	oldMemory?: string;
	newMemory?: string;
	createdAt?: string;
	actorId?: string;
}

export interface MemoryRecord {
	id: string;
	content: string;
	userId?: string;
	agentId?: string;
	sessionId?: string;
	appId?: string;
	metadata?: Record<string, unknown>;
	categories?: string[];
	input?: MemoryMessage[];
	history?: MemoryHistoryEvent[];
	score?: number;
	createdAt?: string;
	updatedAt?: string;
	expirationDate?: string;
	structuredAttributes?: Record<string, unknown>;
	synthesized?: boolean;
	lifecycleState?: string;
	feedback?: MemoryFeedback;
	graphOnly?: boolean;
	relation?: {
		source: MemoryGraphEndpoint;
		target: MemoryGraphEndpoint;
		name?: string;
	};
	port?: MemoryPortLink;
}

export interface MemoryPortLink {
	sourceConnectorId: string;
	sourceConnectorType?: string;
	sourceConnectorName?: string;
	sourceMemoryId: string;
	originConnectorId?: string;
	originMemoryId?: string;
	copiedAt: string;
	contentFingerprint: string;
	destMemoryId?: string;
}

export interface MemoryGraphEndpoint {
	id: string;
	label: string;
	types?: string[];
}

export interface MemoryWriteInput {
	content?: string;
	messages?: MemoryMessage[];
	userId?: string;
	agentId?: string;
	sessionId?: string;
	metadata?: Record<string, unknown>;
	/** Vendor memory type. Omitted lets a vendor that can infer it do so. */
	type?: string;
	/** 1 (trivial) to 10 (critical), for vendors that rank by importance. */
	importance?: number;
}

/** What to build a context block for. */
export interface MemoryContextInput {
	/** What the agent is about to work on (a repository, a task). Steers retrieval. */
	query?: string;
	userId?: string;
	agentId?: string;
	sessionId?: string;
	/** One brain's content, for vendors that divide memory into brains. */
	brainId?: string;
	/** Most tokens the block may use. Clamped to MEMORY_CONTEXT_BUDGET_MIN..MAX. */
	tokenBudget?: number;
	/** Most candidate memories to consider. */
	limit?: number;
	/**
	 * Only memories that belong to nobody in particular: anything the vendor
	 * ties to a person (`userId`) is left out. Native assembly that cannot
	 * promise this must refuse, so the generic path can filter.
	 */
	sharedOnly?: boolean;
}

/** A ready-to-inject block of memory, within a token budget. */
export interface MemoryContextResult {
	/** Plain text ready to inject; empty when nothing relevant was found. */
	context: string;
	/** The memories that reached the block, when the vendor reports them. */
	memoryIds: string[];
	/** About four characters a token; an estimate, not a tokenizer count. */
	tokensEstimate: number;
	tokenBudget: number;
	/** Candidates that did not fit. Non-zero means "raise the budget", not "nothing known". */
	droppedForBudget: number;
	/** How it was built: the vendor's own assembly, or from search or list results. */
	strategy: "native" | "search" | "list";
}

export const MEMORY_CONTEXT_BUDGET_MIN = 100;
export const MEMORY_CONTEXT_BUDGET_MAX = 8_000;
export const MEMORY_CONTEXT_BUDGET_DEFAULT = 1_200;

export interface MemoryUpdateInput {
	content: string;
	metadata?: Record<string, unknown>;
}

/** Lifecycle states a vendor can filter on. */
export const MEMORY_STATUS_FILTERS = [
	"confirmed",
	"pending",
	"superseded",
	"rejected",
] as const;

export type MemoryStatusFilter = (typeof MEMORY_STATUS_FILTERS)[number];

export function isMemoryStatusFilter(value: unknown): value is MemoryStatusFilter {
	return MEMORY_STATUS_FILTERS.includes(value as MemoryStatusFilter);
}

export const MEMORY_IMPORTANCE_MIN = 1;
export const MEMORY_IMPORTANCE_MAX = 10;

/**
 * Optional narrowing a vendor may honour. A vendor that cannot express one
 * ignores it; none of them widens what a caller may read.
 */
export interface MemoryPassThroughFilter {
	/** Lifecycle state. Vendors that track one default to current, confirmed memories. */
	status?: MemoryStatusFilter;
	/** Vendor memory type (fact, preference, …). */
	type?: string;
	/** Vendor scope (project, user, session, …). */
	scope?: string;
	/** One brain's content, for vendors that divide memory into brains. */
	brainId?: string;
	/** ISO-8601 instant: the memories that were valid at that time. */
	asOf?: string;
}

export interface MemorySearchQuery extends MemoryPassThroughFilter {
	query: string;
	userId?: string;
	agentId?: string;
	sessionId?: string;
	limit?: number;
	threshold?: number;
}

export interface MemoryListFilter extends MemoryPassThroughFilter {
	userId?: string;
	agentId?: string;
	sessionId?: string;
	limit?: number;
	/**
	 * Rows to skip. Treat it as an opaque position: pass back the `nextOffset`
	 * a previous `listPage()` returned rather than computing one, because a
	 * vendor that filters after fetching counts its own rows, not matches.
	 */
	offset?: number;
}

/** One page of a list, with where the next one starts. */
export interface MemoryListPage {
	records: MemoryRecord[];
	/** Where the next page starts; absent when there is no more. */
	nextOffset?: number;
	/** True when the vendor stopped scanning before it could fill the page. */
	partial?: boolean;
}

export interface MemoryFilterChoice {
	id: string;
	label: string;
	userId?: string;
}

export type MemoryFilterKey = "userId" | "sessionId" | "agentId";

/** Memory page filter declared by a vendor `describe()`. */
export interface MemoryFilterField {
	key: MemoryFilterKey;
	label: string;
	required?: boolean;
	/** Required when creating a memory, even if listing allows it to be empty. */
	writeRequired?: boolean;
	allowCustom?: boolean;
}

export interface MemoryFilterOptions {
	users: MemoryFilterChoice[];
	sessions: MemoryFilterChoice[];
	agents: MemoryFilterChoice[];
}

export type MemoryQueryHint =
	| "session_required"
	| "filter_required"
	| "auth_failed"
	| "unavailable";

export function emptyMemoryFilters(): MemoryFilterOptions {
	return { users: [], sessions: [], agents: [] };
}

export interface MemorySourceDescriptor {
	type: string;
	id: string;
	settings: Record<string, unknown>;
	secretRef?: string | null;
	projectId?: string | null;
	name: string;
	environment?: string;
	/**
	 * Aborts every vendor request this adapter makes. Set by callers with a
	 * deadline (session-start delivery) so a timed-out call stops its fetch
	 * rather than running on in the background.
	 */
	signal?: AbortSignal;
}

export interface MemoryTypeDescriptor {
	type: string;
	displayName: string;
	description?: string;
	internal?: boolean;
	icon?: string;
	capabilities: MemoryCapabilities;
	configFields: FieldDef[];
	/** Memory page filters for this vendor. Empty means no user/session/agent bar. */
	filterFields?: MemoryFilterField[];
	/** Lifecycle states the Memory page may filter on; the first is the default. */
	statusFilters?: MemoryStatusFilter[];
	authStyle: AuthStyle;
	authHelp?: string;
	docsUrl?: string;
}

export interface MemoryAdapter extends ConnectorRuntime {
	readonly type: string;
	capabilities(): MemoryCapabilities;
	healthCheck(): Promise<ConnectorHealthResult>;
	add(input: MemoryWriteInput): Promise<MemoryRecord[]>;
	search(query: MemorySearchQuery): Promise<MemoryRecord[]>;
	get(id: string): Promise<MemoryRecord | null>;
	list(filter: MemoryListFilter): Promise<MemoryRecord[]>;
	/** A page with its continuation. Optional; callers fall back to `list()`. */
	listPage?(filter: MemoryListFilter): Promise<MemoryListPage>;
	listFilters(): Promise<MemoryFilterOptions>;
	update(id: string, input: MemoryUpdateInput): Promise<MemoryRecord>;
	delete(id: string): Promise<void>;
	feedback(id: string, input: MemoryFeedbackInput): Promise<MemoryFeedback>;
	/**
	 * The vendor's own context assembly, when `capabilities().buildContext`.
	 * May throw `UnsupportedMemoryCapabilityError` for an input it cannot
	 * honour exactly (e.g. a person filter), and callers then fall back.
	 * Use `buildMemoryContext()` rather than calling this directly.
	 */
	buildContext?(input: MemoryContextInput): Promise<MemoryContextResult>;
}

export interface MemoryAdapterFactory {
	type: string;
	create(descriptor: MemorySourceDescriptor): MemoryAdapter;
	describe(): MemoryTypeDescriptor;
	/**
	 * Check a connector's config when it is saved. Throw an Error whose message
	 * tells the operator what to fix. Optional.
	 */
	validateConfig?(input: MemoryConfigInput): void;
}

export interface MemoryConfigInput {
	settings: Record<string, unknown>;
	/** Whether the saved connector will carry a credential. */
	hasSecret: boolean;
}

export class UnsupportedMemoryCapabilityError extends Error {
	readonly capability: string;
	readonly sourceType: string;
	constructor(sourceType: string, capability: string, message?: string) {
		super(
			message ||
				`Capability "${capability}" is not supported by memory connector "${sourceType}".`
		);
		this.name = "UnsupportedMemoryCapabilityError";
		this.capability = capability;
		this.sourceType = sourceType;
	}
}

/**
 * A list or search filter value the vendor cannot address (for example a
 * LangGraph namespace label containing "."). Reported to the caller as an
 * invalid filter rather than as an unavailable connector.
 */
export class InvalidMemoryFilterError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvalidMemoryFilterError";
	}
}
