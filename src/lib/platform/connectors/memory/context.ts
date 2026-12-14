/**
 * Provider-neutral context building.
 *
 * Every memory connector can hand an agent a ready-to-inject block of what it
 * remembers, within a token budget:
 *
 * - A vendor that assembles context itself advertises `buildContext` in
 *   `capabilities()` and implements `buildContext()` (memmesh's
 *   `/memory/context`, Zep's thread context). It may refuse an input it
 *   cannot honour exactly, such as a person filter its endpoint ignores, by
 *   throwing `UnsupportedMemoryCapabilityError`; the generic path then runs.
 * - Everyone else gets the generic path: search (when there is a query and
 *   the vendor can search) or list, then rank, de-duplicate and trim to the
 *   budget.
 *
 * Whose memory is enforced here too, whatever the vendor does:
 *
 * - A `userId` is refused (`UnsupportedMemoryCapabilityError`) unless the
 *   adapter advertises `filtersByUser`, and any record that comes back tied
 *   to somebody else is dropped.
 * - `sharedOnly` skips native assembly (an opaque block that cannot be
 *   narrowed) and drops every record tied to a person.
 *
 * `sanitize` lets the caller scan what goes in: it sees each memory's text on
 * the generic path and the whole block on the native one, and returns the
 * text to keep (masked, say) or null to leave it out. Whatever path ran, the
 * block never exceeds the budget.
 */

import {
	MEMORY_CONTEXT_BUDGET_DEFAULT,
	MEMORY_CONTEXT_BUDGET_MAX,
	MEMORY_CONTEXT_BUDGET_MIN,
	UnsupportedMemoryCapabilityError,
	type MemoryAdapter,
	type MemoryContextInput,
	type MemoryContextResult,
	type MemoryRecord,
} from "./types";

/** Candidates considered by default, and at most. */
export const MEMORY_CONTEXT_LIMIT_DEFAULT = 30;
export const MEMORY_CONTEXT_LIMIT_MAX = 100;
/** One memory's longest line in a block; longer ones are cut. */
export const MEMORY_CONTEXT_ITEM_MAX_CHARS = 600;
/** Characters per token for the estimate (the usual rule of thumb for English). */
const CHARS_PER_TOKEN = 4;

/** Lifecycle states that are not current knowledge. */
const STALE_STATES = new Set(["superseded", "rejected", "deleted", "archived"]);

export type MemoryContextSanitizer = (text: string) => string | null;

export interface BuildMemoryContextOptions {
	sanitize?: MemoryContextSanitizer;
}

export function estimateTokens(text: string): number {
	return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
}

export function clampTokenBudget(value: unknown): number {
	const n =
		typeof value === "number" && Number.isFinite(value)
			? Math.floor(value)
			: MEMORY_CONTEXT_BUDGET_DEFAULT;
	return Math.min(MEMORY_CONTEXT_BUDGET_MAX, Math.max(MEMORY_CONTEXT_BUDGET_MIN, n));
}

function clampLimit(value: unknown): number {
	const n =
		typeof value === "number" && Number.isFinite(value)
			? Math.floor(value)
			: MEMORY_CONTEXT_LIMIT_DEFAULT;
	return Math.min(MEMORY_CONTEXT_LIMIT_MAX, Math.max(1, n));
}

function trimmed(value?: string): string | undefined {
	const next = String(value ?? "").trim();
	return next || undefined;
}

/** One line per memory: whitespace collapsed, cut at a fixed length. */
function oneLine(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > MEMORY_CONTEXT_ITEM_MAX_CHARS
		? `${flat.slice(0, MEMORY_CONTEXT_ITEM_MAX_CHARS - 1)}…`
		: flat;
}

function timeOf(record: MemoryRecord): number {
	const raw = record.updatedAt || record.createdAt;
	const t = raw ? Date.parse(raw) : NaN;
	return Number.isFinite(t) ? t : 0;
}

/**
 * Best first: by score when the vendor ranked them (search), otherwise the
 * most recently changed. Records keep their original order on ties, so a
 * vendor's own ranking survives.
 */
export function rankMemories(records: MemoryRecord[]): MemoryRecord[] {
	return records
		.map((record, index) => ({ record, index }))
		.sort((a, b) => {
			const sa = a.record.score;
			const sb = b.record.score;
			if (sa !== undefined && sb !== undefined && sa !== sb) return sb - sa;
			if (sa !== undefined && sb === undefined) return -1;
			if (sa === undefined && sb !== undefined) return 1;
			const ta = timeOf(a.record);
			const tb = timeOf(b.record);
			if (ta !== tb) return tb - ta;
			return a.index - b.index;
		})
		.map(({ record }) => record);
}

/** Cuts a block to the budget at a line boundary where it can. */
export function trimToBudget(text: string, tokenBudget: number): string {
	const max = tokenBudget * CHARS_PER_TOKEN;
	if (text.length <= max) return text;
	const cut = text.slice(0, max);
	const lastBreak = cut.lastIndexOf("\n");
	return (lastBreak > max / 2 ? cut.slice(0, lastBreak) : cut).trimEnd();
}

function empty(tokenBudget: number, strategy: MemoryContextResult["strategy"]): MemoryContextResult {
	return { context: "", memoryIds: [], tokensEstimate: 0, tokenBudget, droppedForBudget: 0, strategy };
}

/** Records the scope allows: never someone else's, and nobody's in particular when shared only. */
export function recordsForScope(
	records: MemoryRecord[],
	scope: { userId?: string; sharedOnly?: boolean }
): MemoryRecord[] {
	return records.filter((record) => {
		const owner = trimmed(record.userId);
		if (scope.sharedOnly && owner) return false;
		if (scope.userId && owner && owner !== scope.userId) return false;
		return true;
	});
}

/** The generic block: ranked, de-duplicated, sanitized lines within the budget. */
export function assembleContext(
	records: MemoryRecord[],
	tokenBudget: number,
	strategy: "search" | "list",
	sanitize?: MemoryContextSanitizer
): MemoryContextResult {
	const lines: string[] = [];
	const memoryIds: string[] = [];
	const seen = new Set<string>();
	let used = 0;
	let dropped = 0;
	for (const record of rankMemories(records)) {
		if (record.graphOnly) continue;
		if (record.lifecycleState && STALE_STATES.has(record.lifecycleState.toLowerCase())) continue;
		const raw = trimmed(record.content);
		if (!raw) continue;
		const clean = sanitize ? sanitize(raw) : raw;
		if (!clean) continue;
		const line = `- ${oneLine(clean)}`;
		const key = line.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		// +1 for the newline that joins it to the previous line.
		const cost = estimateTokens(line) + (lines.length ? 1 : 0);
		if (used + cost > tokenBudget) {
			dropped++;
			continue;
		}
		used += cost;
		lines.push(line);
		memoryIds.push(record.id);
	}
	const context = lines.join("\n");
	return {
		context,
		memoryIds,
		tokensEstimate: estimateTokens(context),
		tokenBudget,
		droppedForBudget: dropped,
		strategy,
	};
}

async function nativeContext(
	adapter: MemoryAdapter,
	input: MemoryContextInput,
	tokenBudget: number,
	sanitize?: MemoryContextSanitizer
): Promise<MemoryContextResult | null> {
	if (!adapter.capabilities().buildContext || typeof adapter.buildContext !== "function") {
		return null;
	}
	let result: MemoryContextResult;
	try {
		result = await adapter.buildContext({ ...input, tokenBudget });
	} catch (error) {
		if (error instanceof UnsupportedMemoryCapabilityError) return null;
		throw error;
	}
	const raw = trimmed(result.context);
	if (!raw) return { ...empty(tokenBudget, "native"), droppedForBudget: result.droppedForBudget || 0 };
	const clean = sanitize ? sanitize(raw) : raw;
	if (!clean) return empty(tokenBudget, "native");
	const context = trimToBudget(clean, tokenBudget);
	return {
		context,
		memoryIds: Array.isArray(result.memoryIds) ? result.memoryIds.filter((id) => typeof id === "string") : [],
		tokensEstimate: estimateTokens(context),
		tokenBudget,
		droppedForBudget: Math.max(0, Math.floor(result.droppedForBudget || 0)),
		strategy: "native",
	};
}

/**
 * A ready-to-inject block from any memory connector. Vendor errors propagate;
 * the caller decides what a failure means (for delivery: nothing from this
 * connector).
 */
export async function buildMemoryContext(
	adapter: MemoryAdapter,
	input: MemoryContextInput,
	options: BuildMemoryContextOptions = {}
): Promise<MemoryContextResult> {
	const tokenBudget = clampTokenBudget(input.tokenBudget);
	const limit = clampLimit(input.limit);
	const query = trimmed(input.query);
	const scope = {
		userId: trimmed(input.userId),
		agentId: trimmed(input.agentId),
		sessionId: trimmed(input.sessionId),
		brainId: trimmed(input.brainId),
	};
	const sharedOnly = input.sharedOnly === true;
	const capabilities = adapter.capabilities();
	if (scope.userId && !capabilities.filtersByUser) {
		// Asking a vendor with no notion of a person for one person's memory
		// would hand back everyone's.
		throw new UnsupportedMemoryCapabilityError(adapter.type, "filtersByUser");
	}
	const normalized: MemoryContextInput = { ...scope, query, limit, tokenBudget, ...(sharedOnly ? { sharedOnly } : {}) };
	const allowed = (records: MemoryRecord[]) => recordsForScope(records, { userId: scope.userId, sharedOnly });

	// A vendor's own block is opaque: per-person memories in it cannot be
	// picked out, so shared-only always takes the generic path.
	const native = sharedOnly ? null : await nativeContext(adapter, normalized, tokenBudget, options.sanitize);
	if (native) return native;

	if (query && capabilities.search) {
		const records = await adapter.search({ query, limit, ...scope });
		return assembleContext(allowed(records), tokenBudget, "search", options.sanitize);
	}
	if (capabilities.list) {
		const records = await adapter.list({ limit, ...scope });
		return assembleContext(allowed(records), tokenBudget, "list", options.sanitize);
	}
	return empty(tokenBudget, "list");
}
