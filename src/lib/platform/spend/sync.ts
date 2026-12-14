import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { PullRow } from "@/lib/platform/connectors/pull/crud";
import { SyncOutcome, tenantsOf } from "@/lib/platform/connectors/pull/schedule";
import { connectorContext, parseObject } from "@/lib/platform/connectors/pull/secrets";
import { syncAnthropicCosts, syncOpenAICosts } from "./sources/api-vendors";
import { syncAwsCosts, syncAzureAI, syncAzureCosts, syncBedrock } from "./sources/cloud";
import { syncGcpBilling } from "./sources/gcp";
import { syncChatGPTEnterprise, syncCopilot, syncCursor } from "./sources/seat-vendors";
import { syncClaudeEnterprise, syncLiteLLMBudgets, syncOpenRouterLimits } from "./sources/limit-vendors";
import { CLAUDE_ANALYTICS_READABLE_DAYS, CLAUDE_ANALYTICS_START } from "./sources/claude-analytics";
import { LIMIT_ONLY_SPEND_TYPES } from "@/lib/platform/connectors/spend/descriptors";
import { deleteCopilotUsage, syncCopilotUsage, type CopilotUsageOutcome } from "@/lib/platform/copilot/sync";
import { describeMirror, mirrorVendorSeats, type MirrorOutcome } from "./mirror-seats";
import { PROVIDER_OF_SOURCE, vendorHintHashes } from "./key-hints";
import { VENDOR_COSTS_TABLE, VENDOR_KEYS_TABLE, VENDOR_SEATS_TABLE } from "./table-details";
import { SpendResult, SpendSourceError, SpendWindow, dayOf, mergeCostRows } from "./types";

// Syncing AI spend connectors into each tenant's ClickHouse. Each run re-reads
// the last N days (vendors correct their figures for a while) and replaces the
// connector's rows for those days; seat rosters are replaced whole.

const CONNECTOR_ID = /^spend:[A-Za-z0-9-]{1,64}$/;

/**
 * How far back each vendor's cost history can go. Seat vendors are absent on
 * purpose: they report today's seat holders only, and costing past months from
 * today's roster would invent history.
 */
export const HISTORY_START: Record<string, string> = {
	openai_costs: "2020-06-01",
	anthropic_costs: "2023-01-01",
	// Cost Management keeps years; it is read a year at a time, back until it runs dry.
	azure_openai: "2019-01-01",
	// Cost Explorer: 38 months where multi-year history is enabled, 14 otherwise (see syncBedrock).
	aws_bedrock: "2019-01-01",
	aws_costs: "2019-01-01",
	azure_costs: "2019-01-01",
	// The billing export starts when it was switched on; earlier days are simply absent.
	gcp_costs: "2019-01-01",
	// SHIELD: the Claude Enterprise Analytics API keeps costs from 2026-01-01, at most 365 days back (claude-analytics.ts).
	claude_enterprise: CLAUDE_ANALYTICS_START,
};

/**
 * SHIELD: whether a connector reads costs at all. A Claude Enterprise
 * connector reads them only once it has an Analytics API key; without one it
 * reads spend limits only, and neither imports history nor spends its
 * backfill, so adding the key later still imports from the start.
 */
export function readsCosts(row: { type: string; settings: string; secretRef: string | null }): boolean {
	if (row.type === "claude_enterprise") return connectorContext(row, "").hasSecret("analyticsKey");
	return !LIMIT_ONLY_SPEND_TYPES.includes(row.type);
}

/** Whether the next sync reads the vendor's whole history: on until a full-history sync succeeds. */
export const wantsHistory = (type: string, settings: Record<string, unknown>) => !!HISTORY_START[type] && settings.backfill !== false;

/**
 * SHIELD: vendors that serve only the most recent days, however far back
 * their history starts. The window never starts earlier, so the days a sync
 * replaces are exactly the days it could read, and older days stay stored.
 */
const READABLE_DAYS: Record<string, number> = { claude_enterprise: CLAUDE_ANALYTICS_READABLE_DAYS };

export function windowOf(type: string, settings: Record<string, unknown>, now = new Date()): SpendWindow {
	const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
	const days = [7, 31, 90].includes(Number(settings.lookbackDays)) ? Number(settings.lookbackDays) : 31;
	const start = wantsHistory(type, settings) ? new Date(`${HISTORY_START[type]}T00:00:00Z`) : new Date(end.getTime() - days * 86_400_000);
	const readable = READABLE_DAYS[type];
	const earliest = readable ? new Date(end.getTime() - (readable + 1) * 86_400_000) : null;
	return { start: earliest && earliest > start ? earliest : start, end };
}

const price = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : undefined;
};

export async function fetchSpend(row: PullRow, vaultTenant: string, window: SpendWindow): Promise<SpendResult> {
	const result = await fetchSpendOnly(row, vaultTenant, window);
	// SHIELD: vendor spend limits — a cloud connector also reads the budgets
	// set in the cloud's billing console, unless switched off. A failure is
	// reported beside the costs, never instead of them.
	const c = connectorContext(row, vaultTenant);
	const s = c.settings;
	if (s.budgets === false) return result;
	try {
		if (row.type === "azure_openai" || row.type === "azure_costs") {
			const { azureBudgetsFor } = await import("./sources/cloud-budgets");
			result.limits = await azureBudgetsFor(
				{ tenantId: String(s.tenantId || ""), clientId: String(s.clientId || ""), clientSecret: await c.secret("clientSecret") },
				String(s.subscriptions || "").split(",").map((x) => x.trim()).filter(Boolean),
				{ authorityBase: c.text("authorityBase"), managementBase: c.text("managementBase"), ...c.network }
			);
		} else if ((row.type === "aws_bedrock" || row.type === "aws_costs") && String(s.accountId || "").trim()) {
			const { awsBudgets } = await import("./sources/cloud-budgets");
			result.limits = await awsBudgets(
				{ accessKeyId: String(s.accessKeyId || ""), secretAccessKey: await c.secret("secretAccessKey") },
				String(s.accountId).trim(),
				c.network
			);
		}
	} catch (error) {
		result.limits = undefined;
		result.limitsError = (error as Error).message.slice(0, 200);
	}
	return result;
}

async function fetchSpendOnly(row: PullRow, vaultTenant: string, window: SpendWindow): Promise<SpendResult> {
	const c = connectorContext(row, vaultTenant);
	const s = c.settings;
	const net = c.network;
	switch (row.type) {
		case "openai_costs":
			return syncOpenAICosts(await c.secret("adminKey"), window, { apiBase: c.text("apiBase"), ...net });
		case "anthropic_costs":
			return syncAnthropicCosts(await c.secret("adminKey"), window, { apiBase: c.text("apiBase"), ...net });
		// SHIELD: vendor spend limits — each member's monthly limit set in Claude Enterprise.
		// SHIELD: and, with an Analytics API key, each member's daily costs over the window.
		case "claude_enterprise":
			return syncClaudeEnterprise(await c.secret("adminKey"), {
				apiBase: c.text("apiBase"),
				analyticsKey: c.hasSecret("analyticsKey") ? await c.secret("analyticsKey") : "",
				window,
				...net,
			});
		case "litellm_budgets":
			return syncLiteLLMBudgets(String(s.baseUrl || "").trim(), await c.secret("adminKey"), net);
		case "openrouter":
			return syncOpenRouterLimits(await c.secret("managementKey"), { apiBase: c.text("apiBase"), ...net });
		case "github_copilot":
			return syncCopilot(String(s.org || ""), await c.secret("token"), window, {
				apiBase: c.text("apiBase"),
				seatPrice: price(s.seatPrice),
				// SHIELD: vendor spend limits — the enterprise's billing budgets.
				enterprise: String(s.enterprise || "").trim(),
				...net,
			});
		case "cursor":
			return syncCursor(await c.secret("apiKey"), window, { apiBase: c.text("apiBase"), seatPrice: price(s.seatPrice), ...net });
		case "chatgpt_enterprise":
			return syncChatGPTEnterprise(String(s.workspaceId || ""), await c.secret("apiKey"), window, {
				apiBase: c.text("apiBase"),
				seatPrice: price(s.seatPrice),
				...net,
			});
		case "azure_openai":
			return syncAzureAI(
				{ tenantId: String(s.tenantId || ""), clientId: String(s.clientId || ""), clientSecret: await c.secret("clientSecret") },
				String(s.subscriptions || "").split(",").map((x) => x.trim()).filter(Boolean),
				window,
				{ authorityBase: c.text("authorityBase"), managementBase: c.text("managementBase"), ...net }
			);
		case "aws_bedrock":
			return syncBedrock({ accessKeyId: String(s.accessKeyId || ""), secretAccessKey: await c.secret("secretAccessKey") }, window, {
				endpoint: c.text("endpoint"),
				...net,
			});
		case "aws_costs":
			return syncAwsCosts({ accessKeyId: String(s.accessKeyId || ""), secretAccessKey: await c.secret("secretAccessKey") }, window, {
				endpoint: c.text("endpoint"),
				tagKey: String(s.tagKey || "").trim(),
				...net,
			});
		case "azure_costs":
			return syncAzureCosts(
				{ tenantId: String(s.tenantId || ""), clientId: String(s.clientId || ""), clientSecret: await c.secret("clientSecret") },
				String(s.subscriptions || "").split(",").map((x) => x.trim()).filter(Boolean),
				window,
				{ authorityBase: c.text("authorityBase"), managementBase: c.text("managementBase"), tagKey: String(s.tagKey || "").trim(), ...net }
			);
		// SHIELD: Microsoft 365 Copilot — seats, usage by app and, when switched on, interactions.
		case "m365_copilot": {
			const { fetchM365Copilot } = await import("@/lib/platform/m365-copilot/source");
			const { watermarksOf } = await import("@/lib/platform/m365-copilot/write");
			const m365 = await fetchM365Copilot(
				{ tenantId: String(s.tenantId || ""), clientId: String(s.clientId || ""), clientSecret: await c.secret("clientSecret") },
				{
					usageReports: s.usageReports !== false,
					auditEvents: s.auditEvents === true,
					interactionHistory: s.interactionHistory === true,
					interactionContent: s.interactionHistory === true && s.interactionContent === true,
				},
				window,
				{
					seatPrice: price(s.seatPrice),
					watermarks: watermarksOf(row.metadata),
					authorityBase: c.text("authorityBase"),
					graphBase: c.text("graphBase"),
					graphBetaBase: c.text("graphBetaBase"),
					manageBase: c.text("manageBase"),
					...net,
				}
			);
			return { costs: m365.costs, seats: m365.seats, m365 };
		}
		case "gcp_costs":
			return syncGcpBilling(await c.secret("serviceAccountJson"), window, {
				billingTable: String(s.billingTable || "").trim(),
				labelKey: String(s.labelKey || "").trim(),
				bigQueryBase: c.text("bigQueryBase"),
				...net,
			});
		default:
			throw new SpendSourceError(`Unknown connector type ${row.type}.`);
	}
}

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");
const toChTime = (v: string | null) => {
	if (!v) return null;
	const d = new Date(v);
	return Number.isNaN(d.getTime()) ? null : chTime(d);
};

async function run(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector({ table, values: values.slice(i, i + 5000) }, "insert", tenantId);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

/**
 * The tenant's guard fingerprint key, which the collector hashes key hints
 * with too; "" when it cannot be read or made, which stores no hashes.
 */
async function hintKeyFor(tenantId: string): Promise<string> {
	try {
		const { getGuardFingerprintKey } = await import("@/lib/platform/collector/policy");
		return await getGuardFingerprintKey(tenantId);
	} catch {
		return "";
	}
}

async function writeCosts(tenantId: string, row: PullRow, result: SpendResult, window: SpendWindow, at: string, scope: string) {
	await insert(
		VENDOR_COSTS_TABLE,
		// SHIELD: rows sharing the table's key are summed first; see mergeCostRows.
		mergeCostRows(result.costs).map((c) => ({
			database_config_id: tenantId,
			connector_id: row.id,
			source: row.type,
			day: c.day,
			product: c.product,
			project: c.project,
			item: c.item,
			user: c.user,
			key_id: c.keyId,
			amount: c.amount,
			currency: c.currency,
			quantity: c.quantity,
			unit: c.unit,
			synced_at: at,
		})),
		tenantId
	);
	// The re-read days are replaced; days before the window keep what earlier runs found.
	await run(`DELETE FROM ${VENDOR_COSTS_TABLE} WHERE ${scope} AND day >= '${dayOf(window.start)}' AND synced_at < '${at}'`, tenantId);
}

async function writeTenant(tenantId: string, row: PullRow, result: SpendResult, window: SpendWindow, syncedAt: Date) {
	const at = chTime(syncedAt);
	const scope = `${tenantPredicate(tenantId)} AND connector_id = '${esc(row.id)}'`;
	// SHIELD: costs not read this time (limits only, or the read failed) leave the stored ones alone.
	if (!result.costsSkipped && !result.costsError) await writeCosts(tenantId, row, result, window, at, scope);
	await insert(
		VENDOR_SEATS_TABLE,
		result.seats.map((s) => ({
			database_config_id: tenantId,
			connector_id: row.id,
			source: row.type,
			product: s.product,
			user: s.user,
			display_name: s.displayName,
			plan: s.plan,
			monthly_cost: s.monthlyCost,
			currency: s.currency,
			assigned_at: toChTime(s.assignedAt),
			last_active_at: toChTime(s.lastActiveAt),
			synced_at: at,
		})),
		tenantId
	);
	await run(`DELETE FROM ${VENDOR_SEATS_TABLE} WHERE ${scope} AND synced_at < '${at}'`, tenantId);
	// SHIELD: a key's hint is kept only as keyed hashes under the tenant's key,
	// the same hashes the collector makes of the keys it sees; the hint column
	// is written empty. Without a key nothing of the hint is kept.
	const hintKey = result.keys?.length ? await hintKeyFor(tenantId) : "";
	const provider = PROVIDER_OF_SOURCE[row.type] || "";
	await insert(
		VENDOR_KEYS_TABLE,
		(result.keys || []).map((k) => {
			const hashes = vendorHintHashes(hintKey, provider, k.hint);
			return {
				database_config_id: tenantId,
				connector_id: row.id,
				source: row.type,
				product: k.product,
				key_id: k.keyId,
				name: k.name,
				hint: "",
				hint_hash: hashes.hintHash,
				shape_hash: hashes.shapeHash,
				owner_email: k.ownerEmail,
				owner_name: k.ownerName,
				project: k.project,
				status: k.status,
				created_at: toChTime(k.createdAt),
				last_used_at: toChTime(k.lastUsedAt),
				synced_at: at,
			};
		}),
		tenantId
	);
	await run(`DELETE FROM ${VENDOR_KEYS_TABLE} WHERE ${scope} AND synced_at < '${at}'`, tenantId);
}

export async function syncSpendConnector(row: PullRow): Promise<SyncOutcome> {
	if (!CONNECTOR_ID.test(row.id)) return { ok: false, message: "Not an AI spend connector." };
	const tenants = await tenantsOf(row);
	if (!tenants.length) return { ok: false, message: `No database in ${row.environment} to write to.` };
	const settings = connectorContext(row, tenants[0]).settings;
	const window = windowOf(row.type, settings);
	// SHIELD: a connector reading no costs neither imports history nor spends its backfill.
	const costsRead = readsCosts(row);
	const history = costsRead && wantsHistory(row.type, settings);
	const syncedAt = new Date();
	const result = await fetchSpend(row, tenants[0], window);
	for (const tenant of tenants) await writeTenant(tenant, row, result, window, syncedAt);
	// SHIELD: Microsoft 365 Copilot — activity by app and interactions, then the
	// watermarks, only once every tenant has them.
	if (result.m365) {
		const { identityContext, saveWatermarks, writeM365Tenant } = await import("@/lib/platform/m365-copilot/write");
		const project = row.projectId ? await prisma.project.findUnique({ where: { id: row.projectId }, select: { organisationId: true } }) : null;
		for (const tenant of tenants) {
			const ctx = await identityContext(project?.organisationId ?? null, tenant, result.m365);
			await writeM365Tenant(tenant, row.id, result.m365, ctx, syncedAt);
		}
		await saveWatermarks(row.id, result.m365.watermarks);
	}
	// SHIELD: vendor spend limits — mirrored per tenant with what changed since
	// the last sync. A failed read leaves the stored limits as they were.
	let limits: { count: number; changes: number; error: string } | null = null;
	if (result.limits || result.limitsError) {
		limits = { count: 0, changes: 0, error: result.limitsError || "" };
		if (result.limits && !result.limitsError) {
			try {
				const { writeLimits } = await import("./limits/store");
				const project = row.projectId ? await prisma.project.findUnique({ where: { id: row.projectId }, select: { organisationId: true } }) : null;
				if (!project?.organisationId || !row.projectId) throw new Error("The connector has no project.");
				for (const tenant of tenants) {
					const outcome = await writeLimits(
						{ organisationId: project.organisationId, projectId: row.projectId, databaseConfigId: tenant },
						{ id: row.id, type: row.type },
						result.limits,
						syncedAt
					);
					limits.count = outcome.limits;
					// The first sync is a baseline and reports no changes.
					limits.changes = Math.max(limits.changes, outcome.changes.length);
				}
			} catch (error) {
				limits.error = (error as Error).message.slice(0, 200);
			}
		}
	}
	// The vendor's seats as subscriptions, so the estimate counts the same
	// seats the bill does. A failure here is reported, not fatal: the costs
	// and seats above are already written.
	let mirrored: MirrorOutcome | null = null;
	let mirrorError = "";
	if (result.seats.length) {
		try {
			for (const tenant of tenants) {
				const outcome = await mirrorVendorSeats(tenant, row.id, result.seats);
				mirrored = mirrored
					? { subscriptions: mirrored.subscriptions + outcome.subscriptions, assigned: mirrored.assigned + outcome.assigned, released: mirrored.released + outcome.released, guessed: mirrored.guessed + outcome.guessed }
					: outcome;
			}
		} catch (error) {
			mirrorError = (error as Error).message.slice(0, 200);
		}
	}
	// SHIELD: GitHub Copilot — usage metrics, seat activity and audit events,
	// after the seats and costs are safely written. Reported, never fatal.
	let copilot: CopilotUsageOutcome | null = null;
	if (row.type === "github_copilot") {
		try {
			const c = connectorContext(row, tenants[0]);
			copilot = await syncCopilotUsage(row, tenants, {
				settings,
				token: await c.secret("token"),
				apiBase: c.text("apiBase"),
				network: c.network,
				seats: result.copilotSeats || [],
			});
		} catch (error) {
			copilot = { parts: [], warnings: [`Copilot usage not read: ${(error as Error).message.slice(0, 200)}`] };
		}
	}
	const firstDay = result.costs.reduce((min, c) => (c.day < min ? c.day : min), dayOf(window.end));
	// SHIELD: a failed cost read is not a finished import; the next sync tries the history again.
	if (history && !result.costsError) {
		// Done: later syncs re-read only the recent days. Switching it back on imports everything again.
		const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { settings: true, metadata: true } });
		await prisma.connectorInstance.update({
			where: { id: row.id },
			data: {
				settings: JSON.stringify({ ...parseObject(latest?.settings), backfill: false }),
				metadata: JSON.stringify({ ...parseObject(latest?.metadata), historyFrom: firstDay, historyImportedAt: syncedAt.toISOString() }),
			},
		});
	}
	const total = result.costs.reduce((sum, c) => sum + c.amount, 0);
	const currency = result.costs[0]?.currency || "USD";
	const span = history
		? result.costs.length
			? `in full history (since ${firstDay})`
			: "in full history (none found)"
		: `over ${Math.round((window.end.getTime() - window.start.getTime()) / 86_400_000)} days`;
	const parts = [
		// SHIELD: a connector that reads only spend limits has no costs to report;
		// one whose cost read failed says so instead (its stored costs are kept).
		!costsRead || result.costsSkipped || result.costsError ? "" : `${total.toLocaleString("en-US", { style: "currency", currency, maximumFractionDigits: 2 })} ${span}`,
		result.seats.length ? `${result.seats.length} ${result.seats.length === 1 ? "seat" : "seats"}` : "",
		mirrored ? describeMirror(mirrored) : "",
		mirrorError ? `subscriptions not updated: ${mirrorError}` : "",
		limits && !limits.error ? `${limits.count} ${limits.count === 1 ? "spend limit" : "spend limits"}${limits.changes ? ` (${limits.changes} changed since the last sync)` : ""}` : "",
		limits?.error ? `spend limits not read: ${limits.error}` : "",
		result.costsError ? `costs not read: ${result.costsError.slice(0, 300)}` : "",
		...(copilot?.parts || []),
		...(copilot?.warnings || []),
		...(result.m365 ? describeM365(result.m365) : []),
	].filter(Boolean);
	// SHIELD: a Microsoft 365 Copilot part that failed fails the run, so the
	// connector card shows it and the scheduler retries within the hour; what
	// did sync is already written.
	const failures = result.m365?.failures ?? [];
	if (failures.length) {
		return { ok: false, message: `Synced ${parts.join(", ")}; not read: ${failures.join("; ")}`.slice(0, 1000), costs: result.costs.length, seats: result.seats.length, total };
	}
	return { ok: true, message: `Synced ${parts.join(", ")}.`, costs: result.costs.length, seats: result.seats.length, total };
}

/** SHIELD: what a Microsoft 365 Copilot sync read, for the connector card. */
export function describeM365(m: NonNullable<SpendResult["m365"]>): string[] {
	const purchased = m.licences.reduce((sum, l) => sum + l.purchased, 0);
	const unassigned = m.licences.reduce((sum, l) => sum + Math.max(0, l.purchased - l.assigned), 0);
	const people = new Set(m.activity.map((a) => a.upn)).size;
	return [
		purchased ? `${purchased} Copilot ${purchased === 1 ? "license" : "licenses"}${unassigned ? ` (${unassigned} unassigned)` : ""}` : "",
		m.activityRead ? `activity for ${people} ${people === 1 ? "person" : "people"}` : "",
		m.interactions.length ? `${m.interactions.length} ${m.interactions.length === 1 ? "interaction" : "interactions"}` : "",
		...m.notes,
	];
}

/** Removes a connector's costs and seats from every tenant it wrote to. */
export async function deleteSpendData(row: PullRow) {
	if (!CONNECTOR_ID.test(row.id)) return;
	const tenants = await tenantsOf(row);
	for (const tenant of tenants) {
		for (const table of [VENDOR_COSTS_TABLE, VENDOR_SEATS_TABLE, VENDOR_KEYS_TABLE]) {
			await run(`DELETE FROM ${table} WHERE ${tenantPredicate(tenant)} AND connector_id = '${esc(row.id)}'`, tenant).catch(() => undefined);
		}
		// SHIELD: Microsoft 365 Copilot's activity and interactions go with it.
		if (row.type === "m365_copilot") {
			const { deleteM365Data } = await import("@/lib/platform/m365-copilot/write");
			await deleteM365Data(tenant, row.id);
		}
	}
	// SHIELD: its mirrored spend limits and their history.
	const { deleteLimits } = await import("./limits/store");
	await deleteLimits(row.id).catch(() => undefined);
	// SHIELD: and a GitHub Copilot connector's usage rows.
	if (row.type === "github_copilot") await deleteCopilotUsage(row, tenants);
}
