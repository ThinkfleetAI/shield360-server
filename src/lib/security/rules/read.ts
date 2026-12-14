// SHIELD: host agent.
import type { HostCompileContext } from "./host";
import prisma from "@/lib/prisma";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { freezeStops } from "@/lib/platform/change-control/types";
import { getEdgeSettings, listEdgeInstances } from "@/lib/platform/edge/store";
// SHIELD: Edge firewall — Edge as an enforcer of the network layer.
import { edgeCoverage } from "@/lib/platform/edge/firewall";
import { edgeNetworkCoverage } from "@/lib/platform/edge/network-firewall";
// SHIELD: Edge firewall rules — the IP sets the rules may name.
import { getNetworkFirewallSettings } from "@/lib/platform/edge/network-firewall-store";
import { emptyEdgeWaf, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
// SHIELD: virtual patching — packs come from the effective catalog (bundled + CVE protection feed).
import { ensurePatchFeed } from "@/lib/security/patch-feed/catalog";
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { ACTIVE_OUTCOMES } from "@/lib/platform/response-rules/shared";
import { importQuietly } from "./import";
import { hasEdgeRules } from "./legacy";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { listLegacyCustomRules } from "@/lib/security/rasp/custom-rules-store";
import { effectiveRaspSettings, getRaspDefaults, type RaspDefaults } from "@/lib/security/rasp/defaults";
import { settingsOfRow } from "@/lib/security/rasp/settings";
import { defaultRaspSettings, type RaspSettings } from "@/lib/security/rasp/types";
import { raspActivityQuery } from "@/lib/security/protection/queries";
import { readEdgeAppActivity } from "@/lib/security/runtime-events/read";
import { consoleLog } from "@/utils/log";
import { cloudFirewallFor } from "@/lib/platform/connectors/cloud-firewall/registry";
import { planSecurityGroupChanges, type CloudFirewallConnector } from "@/lib/platform/connectors/cloud-firewall/types";
import { compileAll, crawlerRuleGapsOf, compiledRuleId, evaluatedOrder, noNetwork, wafModeOn, type NetworkCompileContext, type RaspAppContext } from "./compile";
import { compiledIdOf, edgeFirewallIdOf, type SecurityRule, type SecurityRuleSet } from "./model";
import { signInGaps, type CoverageInstance } from "./sign-in-coverage";
import { settingChangesFor, type AppSettingChange } from "./overrides";
import { emailsOf, getRuleSet, type StoredRuleSet } from "./store";
import { buildEdgeHitsQuery, buildEdgeSampleQuery, buildRaspHitsQuery, toSample, TRAFFIC_SETTINGS, TRAFFIC_WINDOW_MS } from "./traffic";
import { readThroughRows, type AppView, type HitsView, type ResponseBlock, type RulesView, type TestView } from "./view";

// SHIELD: security rules engine — the Rules page's reads. Postgres for the
// rule set and every layer's settings; at most two bounded ClickHouse reads
// for the inventory (which apps exist, which Edge routes serve them) and two
// for hit counts, loaded separately. A part that cannot be read is named as
// unavailable, never shown as empty.

const MAX_APPS = 200;
type Rows = Record<string, unknown>[];
type Part = RulesView["unavailable"][number];

export type Inventory = { apps: Map<string, { routes: Set<string>; raspActive: boolean }>; unavailable: Part[] };

async function raspApps(tenantId: string, now: Date): Promise<string[]> {
	const query = raspActivityQuery(tenantId, new Date(now.getTime() - TRAFFIC_WINDOW_MS));
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return ((data || []) as Rows).map((r) => String(r.app ?? "")).filter(Boolean);
}

/** The apps of the environment and the Edge routes that served them in the last day, merged with what the rule set last saw. */
export async function readInventory(databaseConfigId: string, stored: StoredRuleSet, raspRows: { app: string }[], now = new Date()): Promise<Inventory> {
	const unavailable: Part[] = [];
	const window = { start: new Date(now.getTime() - TRAFFIC_WINDOW_MS), end: now };
	const tolerate = async <T>(read: () => Promise<T[]>): Promise<T[]> => {
		try {
			return await read();
		} catch (err) {
			if (!isMissingTable(err)) {
				consoleLog(`Security rules: inventory unavailable (${err instanceof Error ? err.name : "error"})`);
				if (!unavailable.includes("traffic")) unavailable.push("traffic");
			}
			return [];
		}
	};
	const [edge, rasp] = await Promise.all([tolerate(() => readEdgeAppActivity(databaseConfigId, window)), tolerate(() => raspApps(databaseConfigId, now))]);
	const apps = new Map<string, { routes: Set<string>; raspActive: boolean }>();
	const slot = (name: string) => {
		let s = apps.get(name);
		if (!s && apps.size < MAX_APPS) {
			s = { routes: new Set(), raspActive: false };
			apps.set(name, s);
		}
		return s;
	};
	for (const [app, routes] of Object.entries(stored.appRoutes)) routes.forEach((r) => slot(app)?.routes.add(r));
	for (const a of edge) if (a.app && a.route) slot(a.app)?.routes.add(a.route);
	for (const a of rasp) {
		const s = slot(a);
		if (s) s.raspActive = true;
	}
	for (const r of raspRows) {
		const s = slot(r.app);
		if (s) s.raspActive = true;
	}
	return { apps, unavailable };
}

export const appRoutesOf = (inv: Inventory): Record<string, string[]> =>
	Object.fromEntries(Array.from(inv.apps.entries()).filter(([, v]) => v.routes.size).map(([app, v]) => [app, Array.from(v.routes).sort().slice(0, 64)]));

export type Layers = {
	waf: EdgeWafSettings | null;
	raspRows: Awaited<ReturnType<typeof prisma.raspSetting.findMany>>;
	raspDefaults: RaspDefaults | null;
	raspRules: RaspCustomRule[] | null;
	/** SHIELD: network layer — the cloud firewall the port rules go to, and its groups as read; absent: none attached. */
	network?: NetworkCompileContext & { binding: CloudFirewallConnector["binding"] | null };
	/** SHIELD: host agent — hosts reporting and whether automatic actions are on; absent: not read. */
	host?: HostCompileContext | null;
};

/** Every layer's settings this page compiles against. */
export async function readLayers(databaseConfigId: string, canReadRasp: boolean, unavailable: Part[]): Promise<Layers> {
	const part = async <T>(name: Part, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`Security rules: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
			if (!unavailable.includes(name)) unavailable.push(name);
			return null;
		}
	};
	const [edge, rows, defaults, rules] = await Promise.all([
		part("edge", () => getEdgeSettings(databaseConfigId)),
		canReadRasp ? part("rasp", () => prisma.raspSetting.findMany({ where: { databaseConfigId }, orderBy: { app: "asc" }, take: MAX_APPS })) : Promise.resolve(null),
		canReadRasp ? part("rasp", () => getRaspDefaults(databaseConfigId)) : Promise.resolve(null),
		canReadRasp ? part("rasp", () => listLegacyCustomRules(databaseConfigId)) : Promise.resolve(null),
	]);
	// SHIELD: network layer — no connector attached is the normal case (registry.ts); a connector that cannot be read is unavailable, never "no groups".
	const connector = await cloudFirewallFor(databaseConfigId).catch(() => null);
	const groups = connector ? await part("network", () => connector.describe()) : null;
	// SHIELD: Edge firewall — the listeners active instances report, so a port rule Edge enforces says so.
	const instances = await part("edge", () => listEdgeInstances(databaseConfigId));
	// SHIELD: Edge firewall rules — unreadable leaves the IP sets unknown (null), never "none".
	const ipSets = await part("edge", () => getNetworkFirewallSettings(databaseConfigId).then((s) => s.groups.map((g) => g.name)));
	const network = { connector: connector ? { provider: connector.provider } : null, groups, binding: connector?.binding ?? null, edge: edgeCoverage(instances ?? []), edgeNetwork: edgeNetworkCoverage(instances ?? []), ipSets };
	// SHIELD: host agent — the host layer's coverage (a failed read leaves the layer out, never "no hosts").
	const host = await hostContext(databaseConfigId).catch(() => undefined);
	return { waf: edge?.waf ?? null, raspRows: rows ?? [], raspDefaults: defaults?.defaults ?? null, raspRules: rules?.rules ?? null, network, ...(host ? { host } : {}) };
}

/** Each app's RASP settings as it gets them now, for the compiler. */
export function raspContexts(names: string[], layers: Layers, inv: Inventory): RaspAppContext[] {
	if (!layers.raspDefaults) return [];
	const rows = new Map(layers.raspRows.map((r) => [r.app, r]));
	return names.map((app) => {
		const row = rows.get(app);
		const s: RaspSettings = effectiveRaspSettings(row ? settingsOfRow(row as Parameters<typeof settingsOfRow>[0]) : defaultRaspSettings(app), layers.raspDefaults as RaspDefaults);
		// SHIELD: RASP checks in the rules engine — outbound runs only with an allow-list, deception only with decoys (the app's or the environment's).
		const decoys = (s.deception?.paths.length ?? 0) > 0 || (layers.waf ? layers.waf.deception.paths.length > 0 : undefined);
		return { app, mode: s.mode, attacks: s.attacks, enabled: s.enabled, killSwitch: s.killSwitch, active: inv.apps.get(app)?.raspActive ?? false, outboundAllowList: s.allow.outboundHosts.length > 0, decoys };
	});
}

/** SHIELD: identity-aware access — the enabled identity providers and the active Edge instances' editions, for the notes. */
export type AuthContext = { providers?: string[]; editions?: string[]; instances?: CoverageInstance[] };

export async function readAuthContext(databaseConfigId: string, instances?: { status: string; edition?: string }[]): Promise<AuthContext> {
	const { listProviders } = await import("@/lib/security/identity-providers/store");
	const providers = await listProviders(databaseConfigId)
		.then((rows) => rows.filter((r) => r.enabled).map((r) => r.slug))
		.catch(() => undefined);
	const list = instances ?? (await listEdgeInstances(databaseConfigId).catch(() => []));
	return { providers, editions: list.filter((i) => i.status === "active").map((i) => i.edition ?? ""), instances: list as CoverageInstance[] };
}

/** The page's view of a rule set: saved or a draft. */
export function compileView(set: SecurityRuleSet, layers: Layers, inv: Inventory, names: string[], ourPeople: string[] = [], auth: AuthContext = {}, defendApps: string[] = []) {
	const waf: EdgeWafSettings = layers.waf ?? emptyEdgeWaf();
	const appRoutes = appRoutesOf(inv);
	const { instances, ...rest } = auth;
	const gaps = instances ? signInGaps(set, appRoutes, instances) : [];
	const gapCounts = Object.fromEntries(gaps.map((g) => [g.ruleId, g.instances.length]));
	// SHIELD: crawler rules — active instances that do not read them (named on each crawler rule).
	const crawlerRuleGaps = instances ? crawlerRuleGapsOf(instances) : undefined;
	// SHIELD: Defend — the apps running it decide its "installed" notes.
	const all = compileAll(set, { settings: waf, appRoutes, ourPeople, ...rest, gapCounts, crawlerRuleGaps }, raspContexts(names, layers, inv), layers.network ?? noNetwork(), layers.host, { ourPeople, installedApps: defendApps });
	return { compiled: all.rules, order: evaluatedOrder(set, all.rules), signInGaps: gaps, network: all.network };
}

/** The blocks and challenges response rules have in force now, newest first; addresses masked unless the reader may see them. */
async function responseBlocks(databaseConfigId: string, seeClientIps: boolean, now: Date): Promise<ResponseBlock[]> {
	const rows = await prisma.responseAction.findMany({
		where: { databaseConfigId, outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } },
		select: { id: true, ruleId: true, ruleName: true, targetKind: true, target: true, outcome: true, expiresAt: true },
		orderBy: { createdAt: "desc" },
		take: 100,
	});
	return rows.map((r) => ({
		id: r.id,
		ruleId: r.ruleId,
		ruleName: r.ruleName,
		target: seeClientIps && r.targetKind === "client_ip" ? r.target : maskTarget(r.targetKind as Parameters<typeof maskTarget>[0], r.target),
		outcome: r.outcome === "blocked" ? "blocked" : "challenged",
		expiresAt: r.expiresAt?.toISOString() ?? null,
	}));
}

export async function readRulesView(
	scope: { databaseConfigId: string; organisationId: string; userId: string; canManage: boolean; canManageThreshold?: boolean; canReadRasp: boolean; seeClientIps?: boolean },
	now = new Date()
): Promise<RulesView> {
	const unavailable: Part[] = [];
	await ensurePatchFeed();
	// The old custom rules join the rule set the first time it is read.
	await importQuietly(scope.databaseConfigId, scope.userId);
	// SHIELD: one rules engine — and so do the old response rules, as threshold rules.
	await import("./threshold").then(({ importResponseRulesQuietly }) => importResponseRulesQuietly(scope.databaseConfigId, scope.userId));
	const stored = await getRuleSet(scope.databaseConfigId);
	const layers = await readLayers(scope.databaseConfigId, scope.canReadRasp, unavailable);
	const [inv, instances, response, control, defendApps, threatFeeds] = await Promise.all([
		readInventory(scope.databaseConfigId, stored, layers.raspRows, now),
		listEdgeInstances(scope.databaseConfigId).catch(() => {
			if (!unavailable.includes("edge")) unavailable.push("edge");
			return [];
		}),
		responseBlocks(scope.databaseConfigId, scope.seeClientIps === true, now).catch(() => {
			unavailable.push("response");
			return null;
		}),
		getChangeControl(scope.organisationId),
		// SHIELD: Defend — apps that fetched its policy in the last day; unreadable counts as unknown, not as none.
		import("@/lib/security/defend/store")
			.then(({ installedApps }) => installedApps(scope.databaseConfigId, now))
			.then((rows) => rows.map((r) => r.app))
			.catch(() => null),
		// SHIELD: threat intel in Rules — the feeds Edge blocks from, read-only rows; unreadable is said, never shown as none.
		import("@/lib/security/threat-intel/store")
			.then(({ edgeFeedSummaries }) => edgeFeedSummaries(scope.databaseConfigId, now))
			.catch(() => {
				unavailable.push("threat_intel");
				return null;
			}),
	]);
	for (const p of inv.unavailable) if (!unavailable.includes(p)) unavailable.push(p);
	const names = Array.from(new Set([...Array.from(inv.apps.keys()), ...stored.set.rules.flatMap((r) => r.target.apps)])).sort().slice(0, MAX_APPS);
	const { compiled, order, signInGaps: gaps, network: ingress } = compileView(stored.set, layers, inv, names, [], await readAuthContext(scope.databaseConfigId, instances), defendApps ?? []);
	const contexts = new Map(raspContexts(names, layers, inv).map((c) => [c.app, c]));
	const waf = layers.waf;
	const apps: AppView[] = names.map((name) => {
		const routes = Array.from(inv.apps.get(name)?.routes ?? []).sort();
		const c = contexts.get(name);
		return {
			name,
			routes,
			rasp: c ? { active: c.active, enabled: c.enabled && !c.killSwitch, mode: c.mode, attacks: c.attacks } : null,
			edgeModes: Object.fromEntries(routes.map((r) => [r, waf ? wafModeOn(waf, r) : null])),
		};
	});
	const people = await emailsOf([stored.changedByUserId, ...stored.set.rules.map((r) => r.changedByUserId)]);
	return {
		set: stored.set,
		version: stored.version,
		hash: stored.hash,
		updatedAt: stored.updatedAt,
		people,
		compiled,
		order,
		signInGaps: gaps,
		readThrough: readThroughRows({ waf, raspRules: layers.raspRules, responseBlocks: response, threatFeeds }),
		apps,
		edge: {
			defaults: { enabled: waf?.defaults.enabled ?? null, mode: waf?.defaults.mode ?? null, paranoiaLevel: waf?.defaults.paranoiaLevel ?? null, inboundThreshold: waf?.defaults.inboundThreshold ?? null },
			instances: { active: instances.filter((i) => i.status === "active").length, total: instances.filter((i) => i.status !== "revoked").length },
		},
		packs: getEdgeRulePacks().map((p) => ({ id: p.id, cve: p.cve, ...(p.title ? { title: p.title } : {}), inSettings: !!waf?.rulePacks.includes(p.id), override: stored.set.groups.packs[p.id] ?? null })),
		crawlerVerify: { inSettings: waf?.bots.verify ?? null, override: stored.set.groups.crawlerVerify },
		raspDefaults: layers.raspDefaults ? { mode: layers.raspDefaults.mode, attacks: layers.raspDefaults.attacks } : null,
		changeControl: { requireApproval: control.requireApproval, commentMode: control.commentMode, frozen: freezeStops(control.freeze, scope.userId, now) },
		canManage: scope.canManage,
		// SHIELD: one rules engine — threshold rules need what response rules needed (collector.manage) only.
		canManageThreshold: scope.canManageThreshold ?? scope.canManage,
		canReadRasp: scope.canReadRasp,
		unavailable,
		importPending: !!(layers.raspRules?.length || (waf && hasEdgeRules(waf))),
		// SHIELD: network layer — what port rules would write, and, with a connector, the dry run per group.
		network: {
			attached: !!layers.network?.connector,
			binding: layers.network?.binding ?? null,
			desired: ingress,
			plan: layers.network?.groups ? planSecurityGroupChanges(ingress, layers.network.groups) : null,
			// SHIELD: Edge firewall — what each active instance reports, issues included.
			edge: instances.filter((i) => i.status === "active" && i.firewall).map((i) => ({ instance: i.name, listeners: i.firewall?.listeners ?? [], issues: i.firewall?.issues ?? [] })),
		},
		defend: defendApps ? { apps: defendApps } : null,
		// SHIELD: Edge firewall rules — the instances a rule may be scoped to, the IP sets it may name, and each rule's packets per instance.
		edgeFirewall: edgeFirewallView(stored.set, instances, layers.network?.ipSets ?? null),
	};
}

/** SHIELD: Edge firewall rules — what the Rules table shows of Edge's packet firewall. */
export function edgeFirewallView(set: SecurityRuleSet, instances: { id: string; name: string; status: string; networkFirewall?: { hits: { id: string; packets: number }[] } | null }[], ipSets: string[] | null): NonNullable<RulesView["edgeFirewall"]> {
	const hits: Record<string, { instance: string; packets: number }[]> = {};
	for (const rule of set.rules) {
		const id = edgeFirewallIdOf(rule);
		if (!id) continue;
		hits[rule.id] = instances.flatMap((i) => (i.networkFirewall?.hits ?? []).filter((h) => h.id === id).map((h) => ({ instance: i.name, packets: h.packets })));
	}
	return { instances: instances.filter((i) => i.status !== "revoked").map((i) => ({ id: i.id, name: i.name })), ipSets, hits };
}

async function traces(databaseConfigId: string, build: (table: string) => { sql: string; params: Record<string, unknown> } | null): Promise<Rows | null> {
	const scope = await traceReadScope(databaseConfigId);
	const built = build(scope.table);
	if (!built) return null;
	const { data, err } = await queryScopedTracesSql(built.sql, scope, databaseConfigId, { query_params: built.params, clickhouse_settings: TRAFFIC_SETTINGS });
	if (err) throw new Error(typeof err === "string" ? err : "Edge traffic could not be read.");
	return (Array.isArray(data) ? data : []) as Rows;
}

async function raspRead(tenantId: string, built: { sql: string; params: Record<string, unknown> }): Promise<Rows> {
	if (!built.sql.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: TRAFFIC_SETTINGS }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as Rows;
}

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v) || 0);

/** Every rule's matches over the last day: one Edge read and one RASP read. */
export async function readHits(databaseConfigId: string, rules: SecurityRule[], raspRuleIds: string[], now = new Date()): Promise<HitsView> {
	const unavailable: HitsView["unavailable"] = [];
	const out: HitsView["rules"] = Object.fromEntries(rules.map((r) => [r.id, { edge: null, rasp: null, reported: null }]));
	const raspRules: Record<string, number> = {};
	let edgeColumns: Record<string, string> = {};
	const edge = await traces(databaseConfigId, (table) => {
		const q = buildEdgeHitsQuery(table, rules, now);
		edgeColumns = q?.columns ?? {};
		return q?.built ?? null;
	}).catch((err: unknown) => {
		if (!isMissingTable(err)) unavailable.push("edge");
		return null;
	});
	if (edge?.[0]) for (const [id, col] of Object.entries(edgeColumns)) out[id].edge = num(edge[0][col]);
	const sentAs = (r: SecurityRule) => compiledIdOf(r) ?? compiledRuleId(r.id);
	const compiledIds = rules.map(sentAs);
	const q = buildRaspHitsQuery(databaseConfigId, rules, [...compiledIds, ...raspRuleIds], now);
	if (q) {
		const rows = await raspRead(databaseConfigId, q.built).catch((err: unknown) => {
			if (!isMissingTable(err)) unavailable.push("rasp");
			return null;
		});
		const row = rows?.[0];
		if (row) {
			for (const [id, col] of Object.entries(q.columns)) out[id].rasp = num(row[col]);
			rules.forEach((r) => {
				const col = q.reported[sentAs(r)];
				if (col) out[r.id].reported = num(row[col]);
			});
			for (const id of raspRuleIds) if (q.reported[id]) raspRules[id] = num(row[q.reported[id]]);
		}
	}
	return { window: { start: new Date(now.getTime() - TRAFFIC_WINDOW_MS).toISOString(), end: now.toISOString() }, rules: out, raspRules, unavailable };
}

/** "Test against the last 24 hours" for one draft rule: what it would have matched, with masked examples. */
export async function readTest(databaseConfigId: string, rule: SecurityRule, now = new Date()): Promise<Pick<TestView, "edge" | "rasp" | "samples" | "unavailable">> {
	const hits = await readHits(databaseConfigId, [rule], [], now);
	const samples = await traces(databaseConfigId, (table) => buildEdgeSampleQuery(table, rule, now)).catch(() => null);
	return { edge: hits.rules[rule.id].edge, rasp: hits.rules[rule.id].rasp, samples: (samples ?? []).map(toSample), unavailable: hits.unavailable };
}

/**
 * SHIELD: security rules engine — the RASP setting changes a rule set needs
 * in this environment (overrides.ts), against every app's settings as they
 * are now, and the Edge routes each app is served on. Null when RASP's
 * settings cannot be read: a save must not go ahead without knowing.
 */
export async function pendingSettingChanges(databaseConfigId: string, set: SecurityRuleSet, stored: StoredRuleSet, now = new Date()): Promise<{ changes: AppSettingChange[]; appRoutes: Record<string, string[]> } | null> {
	const unavailable: Part[] = [];
	const layers = await readLayers(databaseConfigId, true, unavailable);
	if (unavailable.includes("rasp") || !layers.raspDefaults) return null;
	const inv = await readInventory(databaseConfigId, stored, layers.raspRows, now);
	const names = Array.from(new Set([...Array.from(inv.apps.keys()), ...set.rules.flatMap((r) => r.target.apps)])).sort().slice(0, MAX_APPS);
	return { changes: settingChangesFor(set, raspContexts(names, layers, inv)), appRoutes: appRoutesOf(inv) };
}

/** SHIELD: host agent — hosts reporting in the environment and the organization's mode. */
async function hostContext(databaseConfigId: string): Promise<HostCompileContext> {
	const { hostCoverage, getHostSettings } = await import("@/lib/platform/host-agent/store");
	const { organisationOfConfig } = await import("@/lib/audit/record");
	const [cov, org] = await Promise.all([hostCoverage(databaseConfigId), organisationOfConfig(databaseConfigId)]);
	const settings = org ? await getHostSettings(org) : null;
	return { hosts: cov.hosts, ebpf: cov.ebpf, auto: settings?.mode === "auto" && settings.actions.length > 0 };
}
