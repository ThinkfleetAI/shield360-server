import prisma from "@/lib/prisma";
import { withLease } from "@/lib/scheduler/lease";
import { recordAuditEvent } from "@/lib/audit/route";
import { isCloudEdition } from "@/lib/edition";
import { consoleLog } from "@/utils/log";
import {
	mapLiteLLM,
	pricesURL,
	type ImportScope,
	type LiteLLMEntry,
	type ModelRow,
} from "@/lib/platform/providers/litellm";
import {
	importCatalog,
	providerRow,
	type ImportResult,
} from "@/lib/platform/providers/import-catalog";
import {
	fetchGatewayModels,
	gatewayConnection,
	mapGatewayModels,
} from "@/lib/platform/providers/gateway";
import { LITELLM_PROVIDER_ID } from "@/lib/platform/chat/litellm";

// Keeping every tenant's default prices current.
//
// New models arrive most weeks and a price table nobody refreshes prices
// them late, by family, or not at all. This reads the price list once, and
// the gateway's own list where a tenant has one, and brings each opted-in
// tenant's catalogue up to date. It adds what is missing and updates what it
// imported before. It never writes a row a person created or overrode: that
// is the whole point of provenance.ts, and importCatalog enforces it.
//
// The list is fetched from one URL, LiteLLM's by default or a mirror the
// deployment names, and checked before use: a list that shrank by half is a
// broken download, not a market correction.

const FETCH_TIMEOUT_MS = 20_000;

/** LiteLLM's list holds thousands of models; a fraction of that is a bad read. */
export const MIN_LIST_ENTRIES = 500;

export type PriceList = Record<string, LiteLLMEntry>;

export type FetchOutcome = { data: PriceList; url: string } | { error: string; url: string };

export async function fetchPriceList(
	url: string = pricesURL(),
	fetchImpl: typeof fetch = fetch
): Promise<FetchOutcome> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
	try {
		const response = await fetchImpl(url, { signal: controller.signal, cache: "no-store" });
		if (!response.ok) return { error: `The price list answered HTTP ${response.status}.`, url };
		const json = (await response.json()) as unknown;
		const problem = validatePriceList(json);
		if (problem) return { error: problem, url };
		return { data: json as PriceList, url };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error), url };
	} finally {
		clearTimeout(timer);
	}
}

/** Why a downloaded list must not be used, or null when it may. */
export function validatePriceList(json: unknown): string | null {
	if (!json || typeof json !== "object" || Array.isArray(json)) {
		return "The price list was not a JSON object.";
	}
	const entries = Object.keys(json as object).filter((k) => k !== "sample_spec" && k !== "fallback_generalizations");
	if (entries.length < MIN_LIST_ENTRIES) {
		return `The price list holds ${entries.length} models; at least ${MIN_LIST_ENTRIES} were expected.`;
	}
	return null;
}

export type TenantRefresh = {
	databaseConfigId: string;
	list: ImportResult | null;
	gateway: ImportResult | null;
	errors: string[];
};

/**
 * One tenant's catalogue, brought up to date from the list (and the gateway,
 * when the tenant has one). `list` is passed in by the scheduled run so a
 * hundred tenants do not each download it.
 */
export async function refreshTenantCatalog(
	databaseConfigId: string,
	options: { scope?: ImportScope; list?: PriceList; gateway?: boolean } = {}
): Promise<TenantRefresh> {
	const outcome: TenantRefresh = { databaseConfigId, list: null, gateway: null, errors: [] };

	let list = options.list;
	if (!list) {
		const fetched = await fetchPriceList();
		if ("error" in fetched) outcome.errors.push(fetched.error);
		else list = fetched.data;
	}

	if (list) {
		const mapped = mapLiteLLM(list, options.scope ?? "core");
		const result = await importCatalog(
			databaseConfigId,
			{ models: mapped.models, providers: mapped.providers.map(providerRow) },
			{ refresh: true }
		);
		if ("error" in result) outcome.errors.push(result.error);
		else outcome.list = result;
	}

	if (options.gateway !== false) {
		const gateway = await refreshGatewayRows(databaseConfigId);
		if (gateway && "error" in gateway) outcome.errors.push(gateway.error);
		else if (gateway) outcome.gateway = gateway;
	}

	await recordAuditEvent({
		action: "pricing.catalog.refresh",
		targetType: "catalog",
		targetId: databaseConfigId,
		metadata: {
			tenantId: databaseConfigId,
			outcome: outcome.errors.length ? "error" : "success",
			imported: (outcome.list?.imported ?? 0) + (outcome.gateway?.imported ?? 0),
			updated: (outcome.list?.updated ?? 0) + (outcome.gateway?.updated ?? 0),
			protected: (outcome.list?.protected ?? 0) + (outcome.gateway?.protected ?? 0),
			held: [...(outcome.list?.held ?? []), ...(outcome.gateway?.held ?? [])].slice(0, 20),
			errors: outcome.errors.slice(0, 5),
		},
	}).catch((err) => consoleLog(`Catalog refresh audit not recorded for ${databaseConfigId}: ${err}`));

	return outcome;
}

/** The LiteLLM provider's rows, from the gateway. Null when the tenant has no gateway. */
export async function refreshGatewayRows(
	databaseConfigId: string
): Promise<ImportResult | { error: string } | null> {
	const connection = await gatewayConnection(databaseConfigId);
	if (!connection) return null;
	const { data, error } = await fetchGatewayModels(connection);
	if (error || !data) return { error: error || "The gateway did not answer." };
	const rows = mapGatewayModels(data);
	return importCatalog(
		databaseConfigId,
		{ models: rows, providers: [providerRow(LITELLM_PROVIDER_ID)] },
		{ refresh: true }
	);
}

/**
 * The default a tenant would get for one model, for a reset.
 *
 * The gateway's answer for its own aliases; the list for everything else.
 * Null when neither prices it, in which case there is no default to go back
 * to and the row keeps what it has.
 */
export async function defaultPriceFor(
	databaseConfigId: string,
	provider: string,
	modelId: string
): Promise<ModelRow | null> {
	if (provider === LITELLM_PROVIDER_ID) {
		const connection = await gatewayConnection(databaseConfigId);
		if (connection) {
			const { data } = await fetchGatewayModels(connection);
			const row = data ? mapGatewayModels(data).find((r) => r.model_id === modelId) : undefined;
			if (row) return row;
		}
	}
	const fetched = await fetchPriceList();
	if ("error" in fetched) return null;
	const { models } = mapLiteLLM(fetched.data, "all");
	return models.find((r) => r.provider === provider && r.model_id === modelId) ?? null;
}

/** On in the cloud, where the list is reachable; off for an installed deployment until switched on. */
export function defaultCatalogRefresh(): boolean {
	return isCloudEdition();
}

/**
 * SHIELD: SHIELD360_PRICE_CATALOG_REFRESH=off turns the scheduled refresh off
 * for the whole deployment, whatever each tenant chose: no cron entry, no
 * download. For an install that must make no outbound call it did not ask
 * for. Unset (the default) leaves it to each tenant, as before.
 */
export function catalogRefreshDisabled(env: Record<string, string | undefined> = process.env): boolean {
	const value = (env.SHIELD360_PRICE_CATALOG_REFRESH || "").trim().toLowerCase();
	return ["off", "false", "0", "no", "disabled"].includes(value);
}

/** Whether the scheduled refresh runs for this tenant: their choice, else the edition's default. */
export async function catalogRefreshEnabled(databaseConfigId: string): Promise<boolean> {
	const config = await prisma.pricingConfigs.findUnique({
		where: { databaseConfigId },
		select: { catalogRefresh: true },
	});
	if (config && config.catalogRefresh !== null && config.catalogRefresh !== undefined) {
		return config.catalogRefresh;
	}
	return defaultCatalogRefresh();
}

const LEASE = "catalog-refresh";
const LEASE_TTL_MS = 20 * 60_000;

export type RefreshSummary = {
	ran: boolean;
	/** SHIELD: the deployment switched the refresh off (SHIELD360_PRICE_CATALOG_REFRESH). */
	disabled?: boolean;
	heldBy?: string | null;
	url?: string;
	tenants: number;
	refreshed: TenantRefresh[];
	error?: string;
};

/**
 * The scheduled run: every tenant that opted in, one download of the list.
 *
 * Under a lease, so two workers that both see the job due do not both run
 * it. A tenant that fails does not stop the rest; its errors are in its own
 * entry and in the audit log.
 */
export async function refreshAllTenants(): Promise<RefreshSummary> {
	if (catalogRefreshDisabled()) return { ran: false, disabled: true, tenants: 0, refreshed: [] };
	const outcome = await withLease(LEASE, LEASE_TTL_MS, async () => {
		const configs = await prisma.databaseConfig.findMany({
			select: { id: true },
			orderBy: { createdAt: "asc" },
		});
		// SHIELD: who opted in is decided before anything is downloaded, so an
		// install where nobody did makes no outbound call at all.
		const refreshed: TenantRefresh[] = [];
		const optedIn: string[] = [];
		for (const { id } of configs) {
			try {
				if (await catalogRefreshEnabled(id)) optedIn.push(id);
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				refreshed.push({ databaseConfigId: id, list: null, gateway: null, errors: [error.slice(0, 500)] });
			}
		}
		if (!optedIn.length) return { url: pricesURL(), tenants: configs.length, refreshed };
		const fetched = await fetchPriceList();
		if ("error" in fetched) {
			consoleLog(`Catalog refresh skipped: ${fetched.error}`);
			return { url: fetched.url, tenants: configs.length, refreshed, error: fetched.error };
		}
		for (const id of optedIn) {
			try {
				refreshed.push(await refreshTenantCatalog(id, { list: fetched.data }));
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				refreshed.push({ databaseConfigId: id, list: null, gateway: null, errors: [error.slice(0, 500)] });
				consoleLog(`Catalog refresh failed for ${id}: ${error}`);
			}
		}
		return { url: fetched.url, tenants: configs.length, refreshed };
	});

	if (!outcome.ran) return { ran: false, heldBy: outcome.heldBy, tenants: 0, refreshed: [] };
	return { ran: true, ...outcome.result };
}
