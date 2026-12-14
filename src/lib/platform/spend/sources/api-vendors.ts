import { gatewayJson, NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { CostRow, KeyRow, SpendResult, SpendSourceError, SpendWindow, cost, dayOf } from "../types";

// Pay-per-token API spend as the vendors report it: OpenAI (Admin API costs
// endpoint) and Anthropic (Admin API cost report). Each needs an admin key —
// not an ordinary API key. An admin key is not read-only: it can also manage
// the organisation (members, projects, API keys), so it is stored encrypted
// or read from the Vault, and Shield360 only ever calls the read endpoints.
//
// Both are asked which API key each cost belongs to, because that is what
// makes a bill attributable without changing an app: the key is later matched
// against the keys the collector saw in use on each machine.
//
// The vendors differ in how far they will go. OpenAI reports money per key
// directly. Anthropic reports money per workspace and model only, so each
// day's cost for a model is divided between the keys by the tokens they used
// that day — the total still reconciles to what Anthropic charged.

const MAX_PAGES = 100;

// ---------------------------------------------------------------- OpenAI

type OpenAIBucket = {
	start_time: number;
	results?: {
		amount?: { value?: number; currency?: string };
		line_item?: string | null;
		project_id?: string | null;
		project_name?: string | null;
		api_key_id?: string | null;
	}[];
};

/**
 * OpenAI offers costs grouped by API key only from a date it names in the
 * error it returns for anything earlier ("Try a start_time on or after
 * <epoch>"). A backfill from 2020 therefore reads the years before that date
 * without the key grouping (those rows carry no key), and everything from
 * that date on with it.
 */
export function openAIKeyGroupingStart(message: string): Date | null {
	const match = /start_time on or after (\d{9,11})/.exec(message);
	return match ? new Date(Number(match[1]) * 1000) : null;
}

export async function syncOpenAICosts(adminKey: string, window: SpendWindow, o: { apiBase?: string } & NetworkPolicy): Promise<SpendResult> {
	if (!adminKey) throw new SpendSourceError("Set the OpenAI admin key.");
	const base = (o.apiBase || "https://api.openai.com").replace(/\/+$/, "");
	const headers = { Authorization: `Bearer ${adminKey}`, "Content-Type": "application/json" };

	const projects = new Map<string, string>();
	const list = await openAIRequest<{ data?: { id: string; name?: string }[] }>(`${base}/v1/organization/projects?limit=100&include_archived=true`, { headers }, o).catch(
		() => ({ data: [] as { id: string; name?: string }[] })
	);
	for (const p of list.data || []) projects.set(p.id, p.name || p.id);

	let costs: CostRow[];
	try {
		costs = await openAICostPages(base, headers, projects, window, true, o);
	} catch (error) {
		const from = openAIKeyGroupingStart((error as Error).message);
		if (!from || from <= window.start || from >= window.end) throw error;
		// The early years without keys, then the rest with them.
		const early = await openAICostPages(base, headers, projects, { start: window.start, end: from }, false, o);
		const recent = await openAICostPages(base, headers, projects, { start: from, end: window.end }, true, o);
		costs = [...early, ...recent];
	}
	return { costs, seats: [], keys: await openAIKeys(base, headers, projects, o) };
}

/**
 * OpenAI's Admin API allows thirty requests a minute. A backfill from 2020
 * is a dozen pages of costs plus a key listing per project, and read at full
 * speed it hit that limit and failed outright. So OpenAI requests are paced
 * two seconds apart (the pace is a setting, so tests need not wait), and a
 * 429 is retried once after a pause instead of failing the sync.
 */
const setting = (name: string, fallback: number) => {
	const value = Number(process.env[name]);
	return Number.isFinite(value) && process.env[name] !== undefined ? value : fallback;
};
const openAIPaceMs = () => setting("OPENAI_COSTS_PACE_MS", 2_100);
const openAIRetryMs = () => setting("OPENAI_COSTS_RETRY_MS", 31_000);
/** The most daily buckets one page may hold, per OpenAI's reference. */
const OPENAI_PAGE_BUCKETS = 180;

let lastOpenAIRequestAt = 0;

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

/** One paced request to OpenAI's Admin API, retried once when rate-limited. */
export async function openAIRequest<T>(url: string, init: RequestInit, o: NetworkPolicy): Promise<T> {
	for (let attempt = 0; ; attempt += 1) {
		await sleep(lastOpenAIRequestAt + openAIPaceMs() - Date.now());
		lastOpenAIRequestAt = Date.now();
		try {
			return await gatewayJson<T>(url, init, o);
		} catch (error) {
			const status = (error as { status?: number }).status;
			if (status === 429 && attempt === 0) {
				await sleep(openAIRetryMs());
				continue;
			}
			throw error;
		}
	}
}

async function openAICostPages(
	base: string,
	headers: Record<string, string>,
	projects: Map<string, string>,
	window: SpendWindow,
	byKey: boolean,
	o: NetworkPolicy
): Promise<CostRow[]> {
	const costs: CostRow[] = [];
	let page = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const query = new URLSearchParams({
			start_time: String(Math.floor(window.start.getTime() / 1000)),
			end_time: String(Math.floor(window.end.getTime() / 1000)),
			bucket_width: "1d",
			limit: String(OPENAI_PAGE_BUCKETS),
			...(page ? { page } : {}),
		});
		query.append("group_by", "project_id");
		query.append("group_by", "line_item");
		if (byKey) query.append("group_by", "api_key_id");
		const res = await openAIRequest<{ data?: OpenAIBucket[]; has_more?: boolean; next_page?: string | null }>(`${base}/v1/organization/costs?${query}`, { headers }, o).catch(
			(error) => {
				throw new SpendSourceError(`Reading OpenAI costs failed (needs an admin key): ${(error as Error).message}`);
			}
		);
		for (const bucket of res.data || []) {
			const day = dayOf(new Date(bucket.start_time * 1000));
			for (const r of bucket.results || []) {
				const amount = Number(r.amount?.value) || 0;
				if (!amount) continue;
				costs.push(
					cost({
						day,
						product: "OpenAI API",
						project: r.project_name || (r.project_id ? projects.get(r.project_id) || r.project_id : ""),
						item: r.line_item || "",
						keyId: (byKey && r.api_key_id) || "",
						amount,
						currency: (r.amount?.currency || "usd").toUpperCase(),
					})
				);
			}
		}
		if (!res.has_more || !res.next_page) break;
		page = res.next_page;
	}
	return costs;
}

type OpenAIKey = {
	id?: string;
	name?: string | null;
	redacted_value?: string | null;
	created_at?: number | null;
	last_used_at?: number | null;
	owner_project_access?: string | null;
	owner?: { type?: string; user?: { name?: string; email?: string } | null; service_account?: { name?: string } | null };
};

const unixTime = (value?: number | null) => (value ? new Date(value * 1000).toISOString() : null);

/**
 * Every project's API keys, with the redacted hint the costs are matched on
 * and the member who owns each one. A project whose keys cannot be listed is
 * skipped: keys are how spend is attributed, not how it is counted.
 */
async function openAIKeys(
	base: string,
	headers: Record<string, string>,
	projects: Map<string, string>,
	o: NetworkPolicy
): Promise<KeyRow[]> {
	const keys: KeyRow[] = [];
	for (const [projectId, projectName] of Array.from(projects.entries())) {
		let after = "";
		for (let i = 0; i < MAX_PAGES; i++) {
			const query = new URLSearchParams({ limit: "100", ...(after ? { after } : {}) });
			const res = await openAIRequest<{ data?: OpenAIKey[]; has_more?: boolean; last_id?: string }>(
				`${base}/v1/organization/projects/${encodeURIComponent(projectId)}/api_keys?${query}`,
				{ headers },
				o
			).catch(() => null);
			if (!res) break;
			for (const k of res.data || []) {
				if (!k.id) continue;
				keys.push({
					product: "OpenAI API",
					keyId: k.id,
					name: k.name || "",
					hint: k.redacted_value || "",
					ownerEmail: k.owner?.user?.email || "",
					ownerName: k.owner?.user?.name || k.owner?.service_account?.name || "",
					project: projectName,
					status: k.owner_project_access || "",
					createdAt: unixTime(k.created_at),
					lastUsedAt: unixTime(k.last_used_at),
				});
			}
			if (!res.has_more || !res.last_id) break;
			after = res.last_id;
		}
	}
	return keys;
}

// ---------------------------------------------------------------- Anthropic

type AnthropicBucket = {
	starting_at: string;
	results?: { amount?: string; currency?: string; workspace_id?: string | null; description?: string | null; model?: string | null; cost_type?: string | null }[];
};

type AnthropicUsageBucket = {
	starting_at: string;
	results?: {
		api_key_id?: string | null;
		model?: string | null;
		uncached_input_tokens?: number;
		cache_read_input_tokens?: number;
		output_tokens?: number;
		cache_creation?: { ephemeral_1h_input_tokens?: number; ephemeral_5m_input_tokens?: number };
	}[];
};

type AnthropicKey = {
	id?: string;
	name?: string | null;
	partial_key_hint?: string | null;
	status?: string | null;
	created_at?: string | null;
	created_by?: { id?: string; type?: string } | null;
	scope?: { type?: string; workspace_id?: string } | null;
};

/** Tokens a key used on a model on a day: the weights spend is divided by. */
type KeyTokens = Map<string, Map<string, Map<string, number>>>;

const tokensOf = (r: NonNullable<AnthropicUsageBucket["results"]>[number]) =>
	(r.uncached_input_tokens || 0) +
	(r.cache_read_input_tokens || 0) +
	(r.output_tokens || 0) +
	(r.cache_creation?.ephemeral_1h_input_tokens || 0) +
	(r.cache_creation?.ephemeral_5m_input_tokens || 0);

/**
 * How many tokens each key used, by day and model. Anthropic will not say what
 * a key cost, but it will say what a key used, and its cost report says what
 * each model cost — together they give a key's share of the bill.
 */
async function anthropicKeyTokens(base: string, headers: Record<string, string>, window: SpendWindow, o: NetworkPolicy): Promise<KeyTokens> {
	const byDay: KeyTokens = new Map();
	let page = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const query = new URLSearchParams({ starting_at: window.start.toISOString(), ending_at: window.end.toISOString(), limit: "31", ...(page ? { page } : {}) });
		query.append("group_by[]", "api_key_id");
		query.append("group_by[]", "model");
		const res = await gatewayJson<{ data?: AnthropicUsageBucket[]; has_more?: boolean; next_page?: string | null }>(
			`${base}/v1/organizations/usage_report/messages?${query}`,
			{ headers },
			o
		).catch(() => null);
		// Without usage the costs are still right; they simply stay unattributed.
		if (!res) break;
		for (const bucket of res.data || []) {
			const day = bucket.starting_at.slice(0, 10);
			for (const r of bucket.results || []) {
				const tokens = tokensOf(r);
				if (!tokens || !r.api_key_id) continue;
				const models = byDay.get(day) ?? new Map<string, Map<string, number>>();
				const model = r.model || "";
				const keys = models.get(model) ?? new Map<string, number>();
				keys.set(r.api_key_id, (keys.get(r.api_key_id) || 0) + tokens);
				models.set(model, keys);
				byDay.set(day, models);
			}
		}
		if (!res.has_more || !res.next_page) break;
		page = res.next_page;
	}
	return byDay;
}

/** Every API key in the organisation, with the hint spend is matched on. */
async function anthropicKeys(base: string, headers: Record<string, string>, workspaces: Map<string, string>, o: NetworkPolicy): Promise<KeyRow[]> {
	const keys: KeyRow[] = [];
	let afterId = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const query = new URLSearchParams({ limit: "1000", ...(afterId ? { after_id: afterId } : {}) });
		const res = await gatewayJson<{ data?: AnthropicKey[]; has_more?: boolean; last_id?: string }>(
			`${base}/v1/organizations/api_keys?${query}`,
			{ headers },
			o
		).catch(() => null);
		if (!res) break;
		for (const k of res.data || []) {
			if (!k.id) continue;
			const workspaceId = k.scope?.workspace_id;
			keys.push({
				product: "Anthropic API",
				keyId: k.id,
				name: k.name || "",
				hint: k.partial_key_hint || "",
				ownerEmail: "",
				ownerName: "",
				project: workspaceId ? workspaces.get(workspaceId) || workspaceId : "Default workspace",
				status: k.status || "",
				createdAt: k.created_at || null,
				lastUsedAt: null,
			});
		}
		if (!res.has_more || !res.last_id) break;
		afterId = res.last_id;
	}
	return keys;
}

/**
 * Divides one day's cost for a model between the keys that used it, by tokens.
 * A cost with no matching usage stays whole and unattributed rather than being
 * spread over keys that may not have caused it.
 */
export function splitByKey(row: CostRow, keys: Map<string, number> | undefined): CostRow[] {
	if (!keys || keys.size === 0) return [row];
	const total = Array.from(keys.values()).reduce((sum, n) => sum + n, 0);
	if (!total) return [row];
	const rows: CostRow[] = [];
	let left = row.amount;
	const entries = Array.from(keys.entries()).sort((a, b) => b[1] - a[1]);
	entries.forEach(([keyId, tokens], index) => {
		// The last key takes what remains, so the parts add up to the bill exactly.
		const amount = index === entries.length - 1 ? left : Math.round(row.amount * (tokens / total) * 1e6) / 1e6;
		left = Math.round((left - amount) * 1e6) / 1e6;
		rows.push({ ...row, keyId, amount });
	});
	return rows;
}

export async function syncAnthropicCosts(adminKey: string, window: SpendWindow, o: { apiBase?: string } & NetworkPolicy): Promise<SpendResult> {
	if (!adminKey) throw new SpendSourceError("Set the Anthropic admin key.");
	const base = (o.apiBase || "https://api.anthropic.com").replace(/\/+$/, "");
	const headers = { "x-api-key": adminKey, "anthropic-version": "2023-06-01" };

	const workspaces = new Map<string, string>();
	const list = await gatewayJson<{ data?: { id: string; name?: string }[] }>(`${base}/v1/organizations/workspaces?limit=100`, { headers }, o).catch(
		() => ({ data: [] as { id: string; name?: string }[] })
	);
	for (const w of list.data || []) workspaces.set(w.id, w.name || w.id);

	const [keyTokens, keyList] = await Promise.all([
		anthropicKeyTokens(base, headers, window, o),
		anthropicKeys(base, headers, workspaces, o),
	]);

	const costs: CostRow[] = [];
	let page = "";
	for (let i = 0; i < MAX_PAGES; i++) {
		const query = new URLSearchParams({ starting_at: window.start.toISOString(), ending_at: window.end.toISOString(), limit: "31", ...(page ? { page } : {}) });
		query.append("group_by[]", "workspace_id");
		query.append("group_by[]", "description");
		const res = await gatewayJson<{ data?: AnthropicBucket[]; has_more?: boolean; next_page?: string | null }>(
			`${base}/v1/organizations/cost_report?${query}`,
			{ headers },
			o
		).catch((error) => {
			throw new SpendSourceError(`Reading the Anthropic cost report failed (needs an admin key): ${(error as Error).message}`);
		});
		for (const bucket of res.data || []) {
			const day = bucket.starting_at.slice(0, 10);
			for (const r of bucket.results || []) {
				// Amounts come in the currency's smallest unit (cents), as a decimal string.
				const amount = (Number(r.amount) || 0) / 100;
				if (!amount) continue;
				const row = cost({
					day,
					product: "Anthropic API",
					project: r.workspace_id ? workspaces.get(r.workspace_id) || r.workspace_id : "Default workspace",
					item: r.model || r.description || r.cost_type || "",
					amount,
					currency: (r.currency || "USD").toUpperCase(),
				});
				costs.push(...splitByKey(row, keyTokens.get(day)?.get(r.model || "")));
			}
		}
		if (!res.has_more || !res.next_page) break;
		page = res.next_page;
	}
	return { costs, seats: [], keys: keyList };
}
