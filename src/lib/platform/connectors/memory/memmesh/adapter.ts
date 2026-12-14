/**
 * memmesh memory connector.
 *
 * Targets the HOSTED memmesh (ThinkFleet Memory) service — `https://app.memmesh.ai`,
 * or another deployment of that same API server — not a self-hosted
 * `serve-mcp` binary, which does not expose this HTTP surface. Every call
 * goes through the project-scoped admin API the memmesh SDK and console use:
 *
 *   {endpoint}/api/v1/projects/{projectId}/admin/memory/...
 *
 * Authenticated with a project API key as `Authorization: Bearer <key>`. The
 * key needs memory read (and write, for adding and editing) permission.
 *
 * How Shield360's filters map onto memmesh:
 *
 *   user    → chatIdentityId   (the person a memory is about)
 *   session → sessionKey
 *   agent   → chatbotId
 *
 * What the server can and cannot narrow (checked against memmesh's
 * admin-memory-controller and agent-memory-item-service):
 *
 * - List filters by person, chatbot, type, scope, status, brain and asOf, and
 *   pages with limit (max 500) + offset. It has NO session filter, so a
 *   session-scoped list pages through the project here until it has enough
 *   matches, up to a fixed scan budget, and reports the result as partial when
 *   the budget runs out.
 * - Search filters by session (`sessionKey`, an array), scope, status, brain
 *   and asOf, up to 1000 hits. The route does NOT pass person or chatbot
 *   through, so a search narrowed to either is filtered here, fetching more
 *   hits until the limit is filled.
 * - PATCH, DELETE and feedback do NOT check that the memory belongs to the
 *   project in the URL. The connector therefore fetches the memory through
 *   the correctly scoped `GET /:memoryId` first and refuses anything that is
 *   not this project's own row. That check is the only thing stopping a key
 *   from editing another project's memory by id.
 */

import getMessage from "@/constants/messages";
import type { ConnectorHealthResult } from "../../types";
import type { ResolvedSecret } from "../../datasource/http/secret";
import { SourceResponseError } from "../../datasource/http/safe-fetch";
import { BaseMemoryAdapter } from "../base-adapter";
import {
	MEMORY_DELIVERY_BRAIN_SETTING,
	memoryDeliveryFields,
	memoryHttpVendorFields,
	memoryPageFilters,
} from "../config-fields";
import { memoryBaseUrl, memoryRequest } from "../http";
import {
	UnsupportedMemoryCapabilityError,
	emptyMemoryFilters,
	isMemoryStatusFilter,
	MEMORY_IMPORTANCE_MAX,
	MEMORY_IMPORTANCE_MIN,
	MEMORY_STATUS_FILTERS,
	type MemoryCapabilities,
	type MemoryConfigInput,
	type MemoryContextInput,
	type MemoryContextResult,
	type MemoryFeedback,
	type MemoryFeedbackInput,
	type MemoryFilterChoice,
	type MemoryFilterOptions,
	type MemoryListFilter,
	type MemoryListPage,
	type MemoryPassThroughFilter,
	type MemoryRecord,
	type MemorySearchQuery,
	type MemorySourceDescriptor,
	type MemoryTypeDescriptor,
	type MemoryUpdateInput,
	type MemoryWriteInput,
} from "../types";

export const MEMMESH_DEFAULT_URL = "https://app.memmesh.ai";

/** memmesh ids (projects and memories) are 21-character nanoids. */
const MEMMESH_ID = /^[0-9a-zA-Z]{21}$/;

/** The list route caps a page at 500. */
export const MEMMESH_LIST_PAGE_MAX = 500;
/** The search route caps a page at 1000. */
export const MEMMESH_SEARCH_MAX = 1000;
/** Pages a session-scoped list reads before it reports a partial result. */
export const MEMMESH_SESSION_SCAN_PAGES = 10;
/** Search pages a person- or chatbot-scoped search reads before stopping. */
export const MEMMESH_SUBJECT_SEARCH_ROUNDS = 3;
/** Rows sampled to populate the session and chatbot dropdowns. */
const FILTER_SAMPLE = 200;
/** memmesh `brainId` is a varchar(21). */
const BRAIN_ID_MAX = 21;

const MEMMESH_TYPES = new Set([
	"fact",
	"preference",
	"event",
	"insight",
	"observation",
	"rule",
	"correction",
	"summary",
	"reasoning_trace",
]);

const MEMMESH_SCOPES = new Set(["platform", "project", "location", "agent", "user", "session"]);

const MEMMESH_CAPABILITIES = {
	add: true,
	search: true,
	get: true,
	list: true,
	update: true,
	delete: true,
	feedback: true,
	buildContext: true,
	// chatIdentityId: a list parameter, checked per row on search, and
	// buildContext() refuses a person it cannot filter by.
	filtersByUser: true,
} as const;

/** memmesh's `/memory/context` caps the budget at 32000 and candidates at 200. */
const MEMMESH_CONTEXT_BUDGET_MAX = 32_000;
const MEMMESH_CONTEXT_LIMIT_MAX = 200;
/** memmesh's `intent` is at most 1024 characters. */
const MEMMESH_INTENT_MAX = 1024;

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function stringValue(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed || undefined;
}

function numberValue(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * The search score. memmesh returns both `similarity` (the retrieval match)
 * and `score` (the unified recency × importance × similarity rank the results
 * are sorted by). `score` is the one that orders the page, so it is the one
 * reported; `similarity` is the fallback for rows that carry no `score` (the
 * keyword-only path, which also zeroes `similarity`).
 */
function searchScore(row: Record<string, unknown>): number | undefined {
	return numberValue(row.score) ?? numberValue(row.similarity);
}

/** memmesh appends a synthetic "coverage" row to some search pages. */
function isCoverageRow(row: Record<string, unknown>): boolean {
	return row.source === "coverage" || String(row.id || "").startsWith("coverage-");
}

/** A memmesh memory (or search hit) in Shield360's shape. */
export function normalizeMemmeshRecord(raw: unknown): MemoryRecord | null {
	const row = asRecord(raw);
	const id = stringValue(row.id);
	const content = stringValue(row.content) || "";
	if (!id) return null;
	const categories = [stringValue(row.type), stringValue(row.category)].filter(
		(value): value is string => !!value
	);
	const metadata = asRecord(row.metadata);
	return {
		id,
		content,
		userId: stringValue(row.chatIdentityId),
		agentId: stringValue(row.chatbotId),
		sessionId: stringValue(row.sessionKey),
		metadata: Object.keys(metadata).length ? metadata : undefined,
		categories: categories.length ? Array.from(new Set(categories)) : undefined,
		score: searchScore(row),
		createdAt: stringValue(row.created) || stringValue(row.learnedAt),
		updatedAt: stringValue(row.updated),
		lifecycleState: stringValue(row.status),
	};
}

function rawRows(raw: unknown): Record<string, unknown>[] {
	const body = asRecord(raw);
	const rows = Array.isArray(raw)
		? raw
		: Array.isArray(body.data)
			? body.data
			: Array.isArray(body.results)
				? body.results
				: [];
	return rows.map(asRecord).filter((row) => !isCoverageRow(row));
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
	const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
	return Math.min(max, Math.max(min, n));
}

function isNotFound(error: unknown): boolean {
	return error instanceof SourceResponseError && error.status === 404;
}

function notFound(): Error {
	return new Error(getMessage().MEMORY_DETAIL_NOT_FOUND);
}

/**
 * Validates the optional pass-through filters. Returns the status to send:
 * current, confirmed memories unless the caller picked one — or asked for a
 * point in time, where memmesh's own default (confirmed and superseded rows
 * valid then) is the correct answer.
 */
function passThrough(filter: MemoryPassThroughFilter): {
	status?: string;
	type?: string;
	scope?: string;
	brainId?: string;
	asOf?: string;
} {
	const messages = getMessage();
	if (filter.status !== undefined && !isMemoryStatusFilter(filter.status)) {
		throw new Error(messages.MEMORY_INVALID_STATUS);
	}
	const type = stringValue(filter.type);
	if (type && !MEMMESH_TYPES.has(type)) throw new Error(messages.MEMORY_INVALID_TYPE);
	const scope = stringValue(filter.scope);
	if (scope && !MEMMESH_SCOPES.has(scope)) throw new Error(messages.MEMORY_INVALID_FILTER);
	const brainId = stringValue(filter.brainId);
	if (brainId && brainId.length > BRAIN_ID_MAX) throw new Error(messages.MEMORY_INVALID_FILTER);
	const asOf = stringValue(filter.asOf);
	if (asOf && Number.isNaN(Date.parse(asOf))) throw new Error(messages.MEMORY_INVALID_AS_OF);
	return {
		status: filter.status || (asOf ? undefined : "confirmed"),
		type,
		scope,
		brainId,
		asOf,
	};
}

function choice(id: string, userId?: string): MemoryFilterChoice {
	return userId ? { id, label: id, userId } : { id, label: id };
}

function addChoice(target: MemoryFilterChoice[], seen: Set<string>, next: MemoryFilterChoice) {
	if (!next.id || seen.has(next.id)) return;
	seen.add(next.id);
	target.push(next);
}

export class MemmeshAdapter extends BaseMemoryAdapter {
	readonly type = "memmesh";

	private get projectId(): string {
		const projectId = stringValue(this.descriptor.settings.projectId);
		if (!projectId) throw new Error(getMessage().MEMORY_CONNECTOR_MEMMESH_PROJECT_REQUIRED);
		if (!MEMMESH_ID.test(projectId)) {
			throw new Error(getMessage().MEMORY_CONNECTOR_MEMMESH_PROJECT_INVALID);
		}
		return projectId;
	}

	/** Every call is inside the connector's project; the id is never taken from a request. */
	private path(rest: string): string {
		return `api/v1/projects/${encodeURIComponent(this.projectId)}/${rest.replace(/^\/+/, "")}`;
	}

	private async request<T>(
		rest: string,
		opts: { method?: string; body?: unknown; timeoutMs?: number } = {}
	): Promise<T> {
		const path = this.path(rest);
		// Never send an unauthenticated request: memmesh would answer 401 and
		// the operator would see "rejected the API key" for a key never saved.
		if (!stringValue(this.descriptor.secretRef)) {
			throw new Error(getMessage().MEMORY_CONNECTOR_API_KEY_REQUIRED);
		}
		return memoryRequest<T>(
			this.descriptor,
			memoryBaseUrl(this.descriptor, MEMMESH_DEFAULT_URL),
			path,
			{
				...opts,
				authHeaders: (secret: ResolvedSecret): Record<string, string> => {
					const apiKey = stringValue(secret.credentials.apiKey) || stringValue(secret.raw);
					if (!apiKey) throw new Error(getMessage().MEMORY_CONNECTOR_API_KEY_REQUIRED);
					return { Authorization: `Bearer ${apiKey}` };
				},
			}
		);
	}

	/**
	 * The ownership check. Fetches the memory through memmesh's project-scoped
	 * `GET /:memoryId` and refuses — as not found, so a caller cannot probe for
	 * other projects' ids — unless it is this project's own row. Platform-wide
	 * memories (no project) are readable from every project but not this
	 * connector's to change.
	 */
	private async requireOwned(id: string): Promise<MemoryRecord> {
		const memoryId = String(id || "").trim();
		if (!MEMMESH_ID.test(memoryId)) throw notFound();
		const projectId = this.projectId;
		let raw: unknown;
		try {
			raw = await this.request(`admin/memory/${encodeURIComponent(memoryId)}`);
		} catch (error) {
			if (isNotFound(error)) throw notFound();
			throw error;
		}
		const row = asRecord(raw);
		if (stringValue(row.id) !== memoryId || stringValue(row.projectId) !== projectId) {
			throw notFound();
		}
		const record = normalizeMemmeshRecord(row);
		if (!record) throw notFound();
		return record;
	}

	capabilities(): MemoryCapabilities {
		return { ...MEMMESH_CAPABILITIES };
	}

	async healthCheck(): Promise<ConnectorHealthResult> {
		const started = Date.now();
		try {
			// Cheap, and proves the key, the project and read permission at once.
			await this.request("admin/memory/stats", { timeoutMs: 10_000 });
			return { ok: true, latencyMs: Date.now() - started };
		} catch (error) {
			return {
				ok: false,
				latencyMs: Date.now() - started,
				message: String((error as Error)?.message || error),
			};
		}
	}

	async add(input: MemoryWriteInput): Promise<MemoryRecord[]> {
		const messages = getMessage();
		const content =
			input.content?.trim() ||
			(input.messages || [])
				.map((message) => message.content.trim())
				.filter(Boolean)
				.join("\n");
		if (!content) throw new Error(messages.MEMORY_CONNECTOR_CONTENT_REQUIRED);
		const type = stringValue(input.type);
		if (type && !MEMMESH_TYPES.has(type)) throw new Error(messages.MEMORY_INVALID_TYPE);
		if (
			input.importance !== undefined &&
			(typeof input.importance !== "number" ||
				!Number.isFinite(input.importance) ||
				input.importance < MEMORY_IMPORTANCE_MIN ||
				input.importance > MEMORY_IMPORTANCE_MAX)
		) {
			throw new Error(messages.MEMORY_INVALID_IMPORTANCE);
		}
		const created = await this.request("admin/memory", {
			method: "POST",
			body: {
				content,
				// Omitted unless the caller named one: memmesh infers the type
				// from the content when it is absent.
				...(type ? { type } : {}),
				...(input.importance !== undefined ? { importance: input.importance } : {}),
				// The narrowest scope the write names, so a memory about one
				// person does not become project-wide knowledge. Never
				// "platform": memmesh stores that with no project, visible to
				// every project on the platform.
				scope: input.sessionId ? "session" : input.userId ? "user" : input.agentId ? "agent" : "project",
				...(input.userId ? { chatIdentityId: input.userId } : {}),
				...(input.agentId ? { chatbotId: input.agentId } : {}),
				...(input.sessionId ? { sessionKey: input.sessionId } : {}),
				...(input.metadata ? { metadata: input.metadata } : {}),
			},
		});
		const record = normalizeMemmeshRecord(created);
		return record ? [record] : [];
	}

	async search(query: MemorySearchQuery): Promise<MemoryRecord[]> {
		const q = query.query.trim();
		if (!q) throw new Error(getMessage().MEMORY_CONNECTOR_QUERY_REQUIRED);
		const limit = clampInt(query.limit, 10, 1, MEMMESH_SEARCH_MAX);
		const { type, ...server } = passThrough(query);
		const userId = stringValue(query.userId);
		const agentId = stringValue(query.agentId);
		const sessionId = stringValue(query.sessionId);
		const threshold = numberValue(query.threshold);
		// The search route cannot narrow by person, chatbot or type; those are
		// checked here, so fetch more than the limit to fill it.
		const filtersLocally = !!(userId || agentId || type);
		const batch = filtersLocally
			? Math.min(MEMMESH_SEARCH_MAX, Math.max(limit * 4, 100))
			: limit;
		const rounds = filtersLocally ? MEMMESH_SUBJECT_SEARCH_ROUNDS : 1;

		const hits: MemoryRecord[] = [];
		const seen = new Set<string>();
		let offset = 0;
		for (let round = 0; round < rounds; round++) {
			const body = await this.request("admin/memory/search", {
				method: "POST",
				body: {
					query: q,
					limit: batch,
					...(offset ? { offset } : {}),
					...(server.status ? { status: server.status } : {}),
					...(server.scope ? { scope: server.scope } : {}),
					...(server.brainId ? { brainId: server.brainId } : {}),
					...(server.asOf ? { asOf: server.asOf } : {}),
					...(sessionId ? { sessionKey: [sessionId] } : {}),
				},
			});
			const rows = rawRows(body);
			let belowThreshold = false;
			for (const row of rows) {
				const record = normalizeMemmeshRecord(row);
				if (!record || seen.has(record.id)) continue;
				seen.add(record.id);
				// Rows with no `score` (the keyword-only path) are unranked and
				// cannot be judged against a threshold, so they are kept.
				const score = numberValue(row.score);
				if (threshold !== undefined && score !== undefined && score < threshold) {
					belowThreshold = true;
					continue;
				}
				if (userId && record.userId !== userId) continue;
				if (agentId && record.agentId !== agentId) continue;
				if (type && stringValue(row.type) !== type) continue;
				hits.push(record);
				if (hits.length >= limit) break;
			}
			// Hits are ranked by score, so once one falls below the threshold
			// every later page does too.
			if (hits.length >= limit || rows.length < batch || belowThreshold) break;
			offset += batch;
		}
		return hits.slice(0, limit);
	}

	async get(id: string): Promise<MemoryRecord | null> {
		const memoryId = String(id || "").trim();
		if (!MEMMESH_ID.test(memoryId)) return null;
		try {
			const body = await this.request(`admin/memory/${encodeURIComponent(memoryId)}`);
			return normalizeMemmeshRecord(body);
		} catch (error) {
			if (isNotFound(error)) return null;
			throw error;
		}
	}

	private listParams(filter: MemoryListFilter, limit: number, offset: number): string {
		const server = passThrough(filter);
		const params = new URLSearchParams();
		params.set("limit", String(limit));
		if (offset > 0) params.set("offset", String(offset));
		const userId = stringValue(filter.userId);
		const agentId = stringValue(filter.agentId);
		if (userId) params.set("chatIdentityId", userId);
		if (agentId) params.set("chatbotId", agentId);
		if (server.status) params.set("status", server.status);
		if (server.type) params.set("type", server.type);
		if (server.scope) params.set("scope", server.scope);
		if (server.brainId) params.set("brainId", server.brainId);
		if (server.asOf) params.set("asOf", server.asOf);
		return params.toString();
	}

	async listPage(filter: MemoryListFilter): Promise<MemoryListPage> {
		const limit = clampInt(filter.limit, 50, 1, MEMMESH_LIST_PAGE_MAX);
		const start = clampInt(filter.offset, 0, 0, Number.MAX_SAFE_INTEGER);
		const sessionId = stringValue(filter.sessionId);

		if (!sessionId) {
			const rows = rawRows(await this.request(`admin/memory?${this.listParams(filter, limit, start)}`));
			const records = rows
				.map((row) => normalizeMemmeshRecord(row))
				.filter((row): row is MemoryRecord => !!row);
			return rows.length >= limit ? { records, nextOffset: start + rows.length } : { records };
		}

		// memmesh's list has no session filter. Page through the project in
		// full-size pages, keep the matches, and stop at the limit, the end
		// of the data, or the scan budget — whichever comes first. `position`
		// counts memmesh rows, so the next page resumes exactly where this one
		// stopped reading.
		const records: MemoryRecord[] = [];
		let position = start;
		for (let page = 0; page < MEMMESH_SESSION_SCAN_PAGES; page++) {
			const rows = rawRows(
				await this.request(`admin/memory?${this.listParams(filter, MEMMESH_LIST_PAGE_MAX, position)}`)
			);
			for (let index = 0; index < rows.length; index++) {
				position++;
				const record = normalizeMemmeshRecord(rows[index]);
				if (!record || record.sessionId !== sessionId) continue;
				records.push(record);
				if (records.length >= limit) {
					const more = index < rows.length - 1 || rows.length >= MEMMESH_LIST_PAGE_MAX;
					return more ? { records, nextOffset: position } : { records };
				}
			}
			if (rows.length < MEMMESH_LIST_PAGE_MAX) return { records };
		}
		return { records, nextOffset: position, partial: true };
	}

	async list(filter: MemoryListFilter): Promise<MemoryRecord[]> {
		return (await this.listPage(filter)).records;
	}

	/**
	 * Dropdown values. memmesh's `/insights` is its only subject enumeration:
	 * it groups the project's memories by subject but returns the top few per
	 * card, and knows nothing of sessions or chatbots. A sample of recent
	 * memories fills those in. The Memory page also adds ids seen in results
	 * and ids an operator has typed, so the lists grow with use.
	 */
	async listFilters(): Promise<MemoryFilterOptions> {
		const filters = emptyMemoryFilters();
		const seen = { users: new Set<string>(), sessions: new Set<string>(), agents: new Set<string>() };
		const [insights, sample] = await Promise.allSettled([
			this.request("admin/memory/insights"),
			this.request(`admin/memory?limit=${FILTER_SAMPLE}&status=confirmed`),
		]);

		if (insights.status === "fulfilled") {
			const body = asRecord(insights.value);
			const subjects = ["recentlyActive", "goingQuiet", "highImportance"].flatMap((card) => {
				const list = asRecord(body[card]).subjects;
				return Array.isArray(list) ? list.map(asRecord) : [];
			});
			for (const subject of subjects) {
				const id = stringValue(subject.externalId);
				const kind = stringValue(subject.kind)?.toLowerCase();
				if (!id || id === "project") continue;
				if (kind === "contact" || kind === "user" || kind === "person") {
					addChoice(filters.users, seen.users, choice(id));
				} else if (kind === "agent" || kind === "chatbot") {
					addChoice(filters.agents, seen.agents, choice(id));
				}
			}
		}

		if (sample.status === "fulfilled") {
			for (const row of rawRows(sample.value)) {
				const userId = stringValue(row.chatIdentityId);
				const agentId = stringValue(row.chatbotId);
				const sessionId = stringValue(row.sessionKey);
				if (userId) addChoice(filters.users, seen.users, choice(userId));
				if (agentId) addChoice(filters.agents, seen.agents, choice(agentId));
				if (sessionId) addChoice(filters.sessions, seen.sessions, choice(sessionId, userId));
			}
		}
		return filters;
	}

	async update(id: string, input: MemoryUpdateInput): Promise<MemoryRecord> {
		const owned = await this.requireOwned(id);
		const body = await this.request(`admin/memory/${encodeURIComponent(owned.id)}`, {
			method: "PATCH",
			body: { content: input.content },
		});
		return normalizeMemmeshRecord(body) || { ...owned, content: input.content };
	}

	async delete(id: string): Promise<void> {
		const owned = await this.requireOwned(id);
		await this.request(`admin/memory/${encodeURIComponent(owned.id)}`, { method: "DELETE" });
	}

	/**
	 * memmesh's own assembly: `POST /memory/context` returns a token-budgeted
	 * block with the ids that reached it. That route ranks the whole project
	 * (or one brain) and takes no person, chatbot or session filter, so an
	 * input narrowed to any of them is refused here and built from a filtered
	 * search instead — a block for one person must never carry another's
	 * memories.
	 */
	async buildContext(input: MemoryContextInput): Promise<MemoryContextResult> {
		// Nor can it leave out per-person memories, so a shared-only block is
		// built from search results with those removed.
		if (input.sharedOnly || stringValue(input.userId) || stringValue(input.agentId) || stringValue(input.sessionId)) {
			throw new UnsupportedMemoryCapabilityError(this.type, "buildContext");
		}
		const { brainId } = passThrough({ brainId: input.brainId });
		const tokenBudget = clampInt(input.tokenBudget, 1200, 1, MEMMESH_CONTEXT_BUDGET_MAX);
		const intent = stringValue(input.query)?.slice(0, MEMMESH_INTENT_MAX);
		const body = asRecord(
			await this.request("memory/context", {
				method: "POST",
				body: {
					tokenBudget,
					limit: clampInt(input.limit, 30, 1, MEMMESH_CONTEXT_LIMIT_MAX),
					...(intent ? { intent } : {}),
					...(brainId ? { brainId } : {}),
				},
			})
		);
		const memoryIds = Array.isArray(body.memoryIds)
			? body.memoryIds.filter((id): id is string => typeof id === "string")
			: [];
		return {
			context: stringValue(body.context) || "",
			memoryIds,
			tokensEstimate: numberValue(body.tokensEstimate) ?? 0,
			tokenBudget: numberValue(body.tokenBudget) ?? tokenBudget,
			droppedForBudget: numberValue(body.droppedForBudget) ?? 0,
			strategy: "native",
		};
	}

	async feedback(id: string, input: MemoryFeedbackInput): Promise<MemoryFeedback> {
		if (!input.rating) {
			// memmesh records ratings; it has no way to withdraw one.
			throw new Error(getMessage().MEMORY_CONNECTOR_MEMMESH_FEEDBACK_RATING_REQUIRED);
		}
		const owned = await this.requireOwned(id);
		// memmesh has two ratings; "very negative" is still negative there.
		const rating = input.rating === "positive" ? "positive" : "negative";
		const reason = input.reason?.trim();
		await this.request("memory/feedback", {
			method: "POST",
			body: { memoryId: owned.id, rating, ...(reason ? { comment: reason } : {}) },
		});
		return { rating: input.rating, ...(reason ? { reason } : {}) };
	}
}

/** Save-time checks, so a bad project id or a missing key fails on save, not on first use. */
export function validateMemmeshConfig(input: MemoryConfigInput): void {
	const messages = getMessage();
	const projectId = stringValue(input.settings.projectId);
	if (!projectId) throw new Error(messages.MEMORY_CONNECTOR_MEMMESH_PROJECT_REQUIRED);
	if (!MEMMESH_ID.test(projectId)) throw new Error(messages.MEMORY_CONNECTOR_MEMMESH_PROJECT_INVALID);
	if (!input.hasSecret) throw new Error(messages.MEMORY_CONNECTOR_API_KEY_REQUIRED);
	const brainId = stringValue(input.settings[MEMORY_DELIVERY_BRAIN_SETTING]);
	if (brainId && !MEMMESH_ID.test(brainId)) throw new Error(messages.MEMORY_DELIVERY_BRAIN_INVALID);
}

export const memmeshAdapterFactory = {
	type: "memmesh",
	create: (descriptor: MemorySourceDescriptor) => new MemmeshAdapter(descriptor),
	validateConfig: validateMemmeshConfig,
	describe: (): MemoryTypeDescriptor => ({
		type: "memmesh",
		displayName: "memmesh",
		description: getMessage().MEMORY_CONNECTOR_MEMMESH_DESCRIPTION,
		capabilities: { ...MEMMESH_CAPABILITIES },
		configFields: [
			...memoryHttpVendorFields({ placeholder: MEMMESH_DEFAULT_URL }),
			{
				key: "projectId",
				label: getMessage().MEMORY_CONNECTOR_FIELD_MEMMESH_PROJECT_ID,
				kind: "text",
				group: "settings",
				placeholder: getMessage().MEMORY_CONNECTOR_FIELD_MEMMESH_PROJECT_ID_PLACEHOLDER,
				description: getMessage().MEMORY_CONNECTOR_FIELD_MEMMESH_PROJECT_ID_HELP,
			},
			...memoryDeliveryFields({ brains: true }),
		],
		filterFields: memoryPageFilters([
			{ key: "userId", label: getMessage().MEMORY_CONNECTOR_MEMMESH_USER_FILTER },
			"sessionId",
			{ key: "agentId", label: getMessage().MEMORY_CONNECTOR_MEMMESH_AGENT_FILTER },
		]),
		statusFilters: [...MEMORY_STATUS_FILTERS],
		authStyle: "api-key",
		authHelp: getMessage().MEMORY_CONNECTOR_AUTH_HELP_MEMMESH,
		docsUrl: "https://app.memmesh.ai",
	}),
};
