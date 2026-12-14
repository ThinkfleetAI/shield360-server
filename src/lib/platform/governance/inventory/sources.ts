import prisma from "@/lib/prisma";
import { AGENT_TOOL_CALLS_TABLE } from "@/lib/platform/agent-gateway/table-details";
import { leastPrivilege } from "@/lib/platform/agent-gateway/least-privilege";
import { AGENTS_SUMMARY_TABLE } from "@/lib/platform/agents/table-details";
import { AI_APPS, AI_BUILT_IN_APPS, AI_DESKTOP_APPS, isBrowserProcess } from "@/lib/platform/collector/ai-catalog";
import { classifyInstalledApp, cleanEvidence, isAiClass, type ClassifierVerdicts } from "@/lib/platform/collector/app-class";
import { quote } from "@/lib/platform/collector/drilldown";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { attributableProvider } from "@/lib/platform/collector/shadow-ai";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { splitList } from "@/lib/platform/collector/ai-runtime-signals";
import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { isLiveKeyStatus, keyHygiene } from "@/lib/platform/spend/key-hygiene";
import { VENDOR_COSTS_TABLE, VENDOR_KEYS_TABLE } from "@/lib/platform/spend/table-details";
import { AI_SOURCES } from "@/lib/platform/spend/types";
import { consoleLog } from "@/utils/log";
import { catalogOverridesOrEmpty, installedVerdictsOrNone } from "@/lib/platform/analyst/classify/overrides";
import { keyHintToken } from "@/lib/platform/spend/key-hints";
import { EMPTY_INPUT, toIso, type InventoryInput } from "./assemble";

// The reads behind the AI inventory. Each is what its own area already reads,
// scoped the same way:
//
//   usage, apps, sites, network  the collector tables, as shadow AI and the
//                                approved-models report (#222) read them
//   telemetry                    shield360_agents_summary, as the Agents page reads it
//   gateway                      the agent identities, tool resources and call log
//   subscriptions                Costs → Subscriptions
//   connectors, keys             what spend connectors import (#220's key list)
//   key issues, access findings  #220's key hygiene and #224's access review
//
// Every ClickHouse read carries the tenant predicate (readCollector refuses one
// without it) and every Prisma read is limited to the tenant's database config.
// A source that cannot be read is named in `unavailable` and the rest of the
// register is still built; a table that does not exist yet reads as empty.

export const LOOKBACK_DAYS = 90;
const DAY_MS = 86_400_000;
/** SHIELD: the most installed-software rows one register reads. */
export const INSTALLED_ROW_LIMIT = 50_000;

/** SHIELD: a comma-list column's distinct values across a group, as one comma list. */
const listAggregate = (column: string, max = 16) =>
	`arrayStringConcat(arraySlice(arrayDistinct(arrayFilter(v -> v != '', arrayFlatten(groupArray(splitByChar(',', ${column}))))), 1, ${max}), ',')`;
const AI_HOSTS_AGGREGATE = listAggregate("ai_hosts", 8);
/** How many of one tenant's source reads run at once. */
export const INVENTORY_READ_CONCURRENCY = 4;

/** Runs the tasks it is given at most `max` at a time, in the order they arrive. */
export function concurrencyLimit(max: number) {
	let active = 0;
	const waiting: (() => void)[] = [];
	return async function run<T>(task: () => Promise<T>): Promise<T> {
		if (active >= max) await new Promise<void>((resolve) => waiting.push(resolve));
		active += 1;
		try {
			return await task();
		} finally {
			active -= 1;
			waiting.shift()?.();
		}
	};
}

const text = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));

async function direct(query: string, tenantId: string, via: typeof dataCollector = intelligenceDataCollector): Promise<Record<string, unknown>[]> {
	const { data, err } = await via({ query }, "query", tenantId);
	if (err) throw err instanceof Error ? err : new Error(String(err));
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

export type InventorySources = { input: InventoryInput; unavailable: string[] };

/** SHIELD: inventory lifecycle — the tool names in a resource's catalogue. */
export function catalogToolNames(catalog: unknown): string[] {
	if (!Array.isArray(catalog)) return [];
	return catalog.map((tool) => (tool && typeof tool === "object" ? text((tool as { name?: unknown }).name) : "")).filter(Boolean);
}

/** SHIELD: inventory lifecycle — the host of a resource's URL; never its path, query or credentials. */
export function endpointHost(settings: unknown): string | undefined {
	const url = settings && typeof settings === "object" ? (settings as { url?: unknown }).url : undefined;
	if (typeof url !== "string" || !url) return undefined;
	try {
		return new URL(url).host.toLowerCase() || undefined;
	} catch {
		return undefined;
	}
}

export async function readInventorySources(tenantId: string, now: Date, lookbackDays = LOOKBACK_DAYS): Promise<InventorySources> {
	const t = tenantPredicate(tenantId);
	const window: Window = { start: new Date(now.getTime() - lookbackDays * DAY_MS), end: now };
	const since = ch(window.start);
	const input = EMPTY_INPUT();
	const unavailable: string[] = [];

	// SHIELD: at most a few reads at a time. The scan runs for every tenant on
	// every pod, and firing all of them at once took every ClickHouse
	// connection a page request needed.
	const limit = concurrencyLimit(INVENTORY_READ_CONCURRENCY);
	const attempt = async <T>(name: string, read: () => Promise<T>, fallback: T): Promise<T> => {
		try {
			return await limit(read);
		} catch (err) {
			if (!missingTable(err)) {
				consoleLog(`AI inventory: ${name} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
				unavailable.push(name);
			}
			return fallback;
		}
	};

	// SHIELD: the environment's approved additions to the AI catalogue count as AI here too.
	const additions = await catalogOverridesOrEmpty(tenantId);
	// SHIELD: an AI product this environment's reviewers said is not AI is left out.
	const appNames = Array.from(new Set([...Object.keys(AI_APPS), ...Object.keys(additions.apps)]))
		.filter((name) => !additions.notAiApps[name])
		.map(quote)
		.join(", ");
	const approvedDomains = Object.keys(additions.domains);

	const [usage, apps, sites, network, telemetry, agents, resources, calls, subscriptions, connectors, keys, billed, hygiene, access] =
		await Promise.all([
			attempt("usage", () =>
				readCollector<Record<string, unknown>>(
					`SELECT tool, model, user_name, host_name, count() AS responses,
						sum(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens,
						toString(min(timestamp)) AS first, toString(max(timestamp)) AS last
					FROM ${COLLECTOR_TABLES.usage} FINAL
					WHERE ${t} AND timestamp >= ${since} AND tool != ''
					GROUP BY tool, model, user_name, host_name`,
					tenantId
				), []),
			attempt("apps", () =>
				readCollector<Record<string, unknown>>(
					`SELECT app_name AS name, user_name, host_name, sum(seconds) AS seconds,
						toString(min(timestamp)) AS first, toString(max(timestamp)) AS last
					FROM ${COLLECTOR_TABLES.appActivity} FINAL
					WHERE ${t} AND timestamp >= ${since} AND app_name IN (${appNames})
					GROUP BY name, user_name, host_name`,
					tenantId
				), []),
			attempt("websites", () =>
				readCollector<Record<string, unknown>>(
					`SELECT service AS name, user_name, host_name, sum(seconds) AS seconds,
						toString(min(timestamp)) AS first, toString(max(timestamp)) AS last
					FROM ${COLLECTOR_TABLES.siteActivity} FINAL
					WHERE ${t} AND timestamp >= ${since} AND service != ''
					GROUP BY name, user_name, host_name`,
					tenantId
				), []),
			attempt("network", () =>
				readCollector<Record<string, unknown>>(
					`SELECT provider, process, process_path, bundle_id, app_name, parent_process, max(endpoint_kind) AS kind,
						user_name, host_name, key_fingerprints != '' AS has_key, sum(samples) AS samples,
						toString(min(first_seen)) AS first, toString(max(last_seen)) AS last,
						${AI_HOSTS_AGGREGATE} AS ai_hosts
					FROM ${COLLECTOR_TABLES.networkObservations} FINAL
					WHERE ${t} AND last_seen >= ${since} AND provider != ''
					GROUP BY provider, process, process_path, bundle_id, app_name, parent_process, user_name, host_name, has_key`,
					tenantId
				), []),
			// The summary lives in the tenant's own database. Controller rows
			// without instrumentation are workloads, not known to be AI.
			attempt("telemetry", () =>
				direct(
					`SELECT agent_key, service_name, source, coding_agent_vendor, models, providers, tool_count,
						request_count_24h, coding_active_users_24h,
						toString(first_seen) AS first, toString(last_seen) AS last
					FROM ${AGENTS_SUMMARY_TABLE} FINAL
					WHERE last_seen >= ${since} AND source != 'controller'
						AND lower(environment) NOT IN ('local', 'default_environment')`,
					tenantId
				), []),
			attempt("gateway", () =>
				prisma.agentIdentity.findMany({
					where: { databaseConfigId: tenantId, revokedAt: null },
					select: {
						id: true,
						name: true,
						agentKey: true,
						createdAt: true,
						lastUsedAt: true,
						grants: { where: { databaseConfigId: tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { id: true } },
					},
				}), []),
			attempt("gateway", () =>
				prisma.toolResource.findMany({
					where: { databaseConfigId: tenantId },
					select: { id: true, kind: true, name: true, enabled: true, toolCatalog: true, settings: true, createdAt: true },
				}), []),
			attempt("gateway calls", () =>
				direct(
					`SELECT agent_id, resource_id, count() AS calls,
						toString(min(created_at)) AS first, toString(max(created_at)) AS last
					FROM ${AGENT_TOOL_CALLS_TABLE}
					WHERE ${t} AND method = 'call_tool' AND created_at >= ${since}
					GROUP BY agent_id, resource_id`,
					tenantId,
					dataCollector
				), []),
			attempt("subscriptions", () =>
				prisma.subscription.findMany({
					where: { databaseConfigId: tenantId },
					select: { id: true, name: true, vendor: true, plan: true, createdAt: true, seats: { where: { releasedAt: null }, select: { id: true } } },
				}), []),
			attempt("connectors", () =>
				readCollector<Record<string, unknown>>(
					`SELECT source, product, sum(amount) AS amount, toString(min(day)) AS first, toString(max(day)) AS last
					FROM ${VENDOR_COSTS_TABLE} FINAL
					WHERE ${t} AND ${AI_SOURCES} AND day >= toDate(${since})
					GROUP BY source, product`,
					tenantId
				), []),
			attempt("keys", () =>
				readCollector<Record<string, unknown>>(
					`SELECT source, key_id, product, name, hint_hash, status,
						toString(created_at) AS created_at, toString(last_used_at) AS last_used_at
					FROM ${VENDOR_KEYS_TABLE} FINAL WHERE ${t}`,
					tenantId
				), []),
			attempt("keys", () =>
				readCollector<Record<string, unknown>>(
					`SELECT key_id, toString(max(day)) AS day FROM ${VENDOR_COSTS_TABLE} FINAL
					WHERE ${t} AND key_id != '' AND amount > 0 GROUP BY key_id`,
					tenantId
				), []),
			attempt("key hygiene", () => keyHygiene(tenantId, now), null),
			attempt("agent access review", () => leastPrivilege(tenantId, now), null),
		]);

	input.usage = usage.map((row) => ({
		tool: text(row.tool),
		model: text(row.model),
		user: text(row.user_name),
		host: text(row.host_name),
		responses: num(row.responses),
		tokens: num(row.tokens),
		first: text(row.first),
		last: text(row.last),
	}));
	const activity = (row: Record<string, unknown>) => ({
		name: text(row.name),
		user: text(row.user_name),
		host: text(row.host_name),
		seconds: num(row.seconds),
		first: text(row.first),
		last: text(row.last),
	});
	input.additionalApps = additions.apps;
	input.apps = apps.map((row) => ({ ...activity(row), ...(additions.apps[text(row.name)] ? { vendor: additions.apps[text(row.name)] } : {}) }));
	input.sites = sites.map(activity);
	// SHIELD: approved websites the collector does not time, from browsing history.
	if (approvedDomains.length) {
		const visited = await attempt("approved websites", () =>
			readCollector<Record<string, unknown>>(
				`SELECT domainWithoutWWW(url) AS name, user_name, host_name, sum(visits) AS visits,
					toString(min(visited_at)) AS first, toString(max(visited_at)) AS last
				FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
				WHERE ${t} AND visited_at >= ${since} AND domainWithoutWWW(url) IN (${approvedDomains.map(quote).join(", ")})
				GROUP BY name, user_name, host_name`,
				tenantId
			), []);
		for (const row of visited) {
			const name = text(row.name);
			input.sites.push({ name, user: text(row.user_name), host: text(row.host_name), seconds: 0, visits: num(row.visits), vendor: additions.domains[name]?.vendor, first: text(row.first), last: text(row.last) });
		}
	}
	for (const row of network) {
		const process = text(row.process);
		// Browser visits are the websites' evidence, and an address shared with a
		// provider's other services proves nothing without a key (see shadow AI).
		if (isBrowserProcess(process)) continue;
		const provider = attributableProvider(text(row.provider), num(row.has_key) === 1);
		if (!provider) continue;
		input.network.push({
			provider,
			process,
			user: text(row.user_name),
			host: text(row.host_name),
			samples: num(row.samples),
			first: text(row.first),
			last: text(row.last),
			// SHIELD: app identity, for keying (keys.ts networkAssetKey).
			path: text(row.process_path),
			bundleId: text(row.bundle_id),
			appName: text(row.app_name),
			parent: text(row.parent_process),
			kind: text(row.kind),
			aiHosts: splitList(row.ai_hosts),
		});
	}
	input.telemetry = telemetry.map((row) => ({
		agentKey: text(row.agent_key),
		serviceName: text(row.service_name),
		source: text(row.source),
		codingVendor: text(row.coding_agent_vendor),
		models: list(row.models),
		providers: list(row.providers),
		toolCount: num(row.tool_count),
		requests: num(row.request_count_24h),
		users: num(row.coding_active_users_24h),
		first: text(row.first),
		last: text(row.last),
	}));
	input.gatewayAgents = agents.map((a) => ({
		id: a.id,
		name: a.name,
		agentKey: a.agentKey,
		createdAt: a.createdAt.toISOString(),
		lastUsedAt: a.lastUsedAt ? a.lastUsedAt.toISOString() : null,
		grants: a.grants.length,
	}));
	input.gatewayResources = resources.map((r) => ({
		id: r.id,
		kind: r.kind,
		name: r.name,
		enabled: r.enabled,
		tools: Array.isArray(r.toolCatalog) ? r.toolCatalog.length : 0,
		createdAt: r.createdAt.toISOString(),
		// SHIELD: inventory lifecycle — what the comparator looks at.
		toolNames: catalogToolNames(r.toolCatalog),
		endpoint: endpointHost(r.settings),
	}));
	input.gatewayCalls = calls.map((row) => ({
		agentId: text(row.agent_id),
		resourceId: text(row.resource_id),
		calls: num(row.calls),
		first: text(row.first),
		last: text(row.last),
	}));
	input.subscriptions = subscriptions.map((s) => ({
		id: s.id,
		name: s.name,
		vendor: s.vendor,
		plan: s.plan,
		seats: s.seats.length,
		createdAt: s.createdAt.toISOString(),
	}));
	input.connectors = connectors.map((row) => ({
		source: text(row.source),
		product: text(row.product),
		amount: num(row.amount),
		first: text(row.first),
		last: text(row.last),
	}));
	const lastBilled = new Map(billed.map((row) => [text(row.key_id), text(row.day)]));
	input.keys = keys
		.filter((row) => isLiveKeyStatus(text(row.status)))
		.map((row) => {
			const keyId = text(row.key_id);
			const used = toIso(text(row.last_used_at));
			const bill = toIso(lastBilled.get(keyId) || null);
			return {
				source: text(row.source),
				keyId,
				product: text(row.product),
				name: text(row.name),
				// SHIELD: the key's hint fingerprint token, never a character of the key.
				token: keyHintToken(text(row.hint_hash)),
				createdAt: toIso(text(row.created_at)),
				lastActivity: used && bill ? (used > bill ? used : bill) : (used ?? bill),
			};
		});
	// SHIELD: Microsoft 365 Copilot use by app, from its connector.
	input.m365 = await attempt("m365 copilot", async () => {
		const { copilotInventoryRows } = await import("@/lib/platform/m365-copilot/read");
		return copilotInventoryRows(tenantId, window.start);
	}, []);
	// SHIELD: AI software inventory — what collectors found installed or
	// configured, per machine and person, at its latest snapshot. Installed
	// applications (installed_app) only where they may be AI: AI found inside
	// them, or an identifier or name the catalogue, a reviewer or the analyst
	// names. Each is then classified (collector/app-class.ts) and only an AI
	// tool or an app with AI built in is kept.
	const verdicts: ClassifierVerdicts = await installedVerdictsOrNone(tenantId);
	const aiIds = new Set<string>([
		...[...AI_DESKTOP_APPS, ...AI_BUILT_IN_APPS].flatMap((app) => [...(app.bundleIds ?? []), ...(app.exes ?? [])]).map((id) => id.toLowerCase()),
		...Object.entries(additions.installed ?? {})
			.filter(([, d]) => d.class !== "not_ai")
			.map(([id]) => id),
		...Array.from(verdicts.likelyAi.keys()),
	]);
	const aiNames = new Set([...Object.keys(additions.apps), ...Object.keys(additions.builtInApps ?? {})]);
	const mayBeAi = [
		"evidence != ''",
		aiIds.size ? `lower(identifier) IN (${Array.from(aiIds).slice(0, 5_000).map(quote).join(", ")})` : "",
		aiNames.size ? `name IN (${Array.from(aiNames).slice(0, 5_000).map(quote).join(", ")})` : "",
	]
		.filter(Boolean)
		.join(" OR ");
	input.installed = await attempt("installed software", async () => {
		const rows = await readCollector<Record<string, unknown>>(
			`SELECT kind, identifier, client, target, user_name, host_name,
				argMax(catalog_id, detected_at) AS catalog_id, argMax(name, detected_at) AS name,
				argMax(vendor, detected_at) AS vendor, argMax(version, detected_at) AS version,
				argMax(transport, detected_at) AS transport, argMax(models, detected_at) AS models,
				argMax(path, detected_at) AS path, argMax(evidence, detected_at) AS evidence,
				argMax(sandboxes, detected_at) AS sandboxes,
				toString(min(detected_at)) AS first, toString(max(detected_at)) AS last
			-- Filtered underneath: an aggregate's alias (evidence, name) would
			-- otherwise stand for the column in WHERE (ILLEGAL_AGGREGATION).
			FROM (
				SELECT * FROM ${COLLECTOR_TABLES.aiSoftware} FINAL
				WHERE ${t} AND detected_at >= ${since} AND identifier != ''
					AND (kind != 'installed_app' OR ${mayBeAi})
			)
			GROUP BY kind, identifier, client, target, user_name, host_name
			LIMIT ${INSTALLED_ROW_LIMIT}`,
			tenantId
		);
		const out: NonNullable<InventoryInput["installed"]> = [];
		for (const row of rows) {
			const kind = text(row.kind);
			const evidence = cleanEvidence(text(row.evidence));
			const base = {
				kind,
				identifier: text(row.identifier),
				catalogId: text(row.catalog_id),
				name: text(row.name),
				vendor: text(row.vendor),
				evidence,
			};
			let aiClass: "ai_tool" | "ai_built_in" | undefined;
			let aiClassSource: NonNullable<InventoryInput["installed"]>[number]["aiClassSource"];
			if (kind === "app" || kind === "installed_app") {
				const c = classifyInstalledApp(base, additions, verdicts);
				if (isAiClass(c)) {
					aiClass = c.class;
					aiClassSource = c.source;
					if (!base.vendor && c.vendor) base.vendor = c.vendor;
				} else if (kind === "installed_app" || c?.class === "not_ai") continue;
			}
			out.push(installedRow(row, base, aiClass, aiClassSource));
		}
		return out;
	}, []);
	// SHIELD: on-device AI — applications seen with AI inference loaded.
	input.onDevice = await attempt("on-device ai", async () => {
		const rows = await readCollector<Record<string, unknown>>(
			`SELECT process, process_path, bundle_id, app_name, user_name, host_name,
				max(system_process) AS system_process, max(instances) AS instances,
				${listAggregate("runtimes")} AS runtimes, ${listAggregate("model_formats")} AS model_formats,
				toString(min(detected_at)) AS first, toString(max(detected_at)) AS last
			-- Filtered underneath, as above: runtimes is also an aggregate alias.
			FROM (
				SELECT * FROM ${COLLECTOR_TABLES.aiRuntimes} FINAL
				WHERE ${t} AND detected_at >= ${since} AND runtimes != ''
			)
			GROUP BY process, process_path, bundle_id, app_name, user_name, host_name
			LIMIT ${INSTALLED_ROW_LIMIT}`,
			tenantId
		);
		return rows.map((row) => ({
			process: text(row.process),
			path: text(row.process_path),
			bundleId: text(row.bundle_id),
			appName: text(row.app_name),
			user: text(row.user_name),
			host: text(row.host_name),
			runtimes: splitList(row.runtimes),
			modelFormats: splitList(row.model_formats),
			system: num(row.system_process) === 1,
			instances: num(row.instances),
			first: text(row.first),
			last: text(row.last),
		}));
	}, []);
	// SHIELD: code security — AI components the latest scans of the lookback period list.
	input.code = await attempt("code scans", async () => {
		const { readCodeAiComponents } = await import("@/lib/security/code/governance");
		return readCodeAiComponents(tenantId, window.start);
	}, []);
	for (const item of hygiene?.items ?? []) input.keyIssues.set(item.keyId, item.issues);
	for (const finding of access?.findings ?? []) {
		input.accessFindings.set(finding.agentId, (input.accessFindings.get(finding.agentId) ?? 0) + 1);
	}

	return { input, unavailable: Array.from(new Set(unavailable)) };
}

/** SHIELD: one installed-software row as the register reads it. */
/** SHIELD: agent sandboxes — the runtime that runs them (NVIDIA OpenShell's gateway, cli/internal/collector/aisoftware/openshell.go). */
const SANDBOX_RUNTIME_CATALOG_ID = "openshell";

function installedRow(
	row: Record<string, unknown>,
	base: { kind: string; identifier: string; catalogId: string; name: string; vendor: string; evidence: string[] },
	aiClass: "ai_tool" | "ai_built_in" | undefined,
	aiClassSource: NonNullable<InventoryInput["installed"]>[number]["aiClassSource"]
): NonNullable<InventoryInput["installed"]>[number] {
	return {
		...base,
		version: text(row.version),
		client: text(row.client),
		transport: text(row.transport),
		target: text(row.target),
		models: text(row.models).split(",").map((m) => m.trim()).filter(Boolean),
		path: text(row.path),
		user: text(row.user_name),
		host: text(row.host_name),
		first: text(row.first),
		last: text(row.last),
		...(aiClass ? { aiClass, aiClassSource } : {}),
		// SHIELD: agent sandboxes — only a runtime that runs them has a count.
		...(base.kind === "runtime" && base.catalogId === SANDBOX_RUNTIME_CATALOG_ID ? { sandboxes: Math.max(0, Math.floor(Number(row.sandboxes) || 0)) } : {}),
	};
}
