import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { cachedJson, MemoryJsonCache, type SharedJsonCache } from "@/lib/cache/shared-json-cache";
import { consoleLog } from "@/utils/log";
import type { SecurityRule } from "@/lib/security/rules/model";
import { buildComponentsQuery, buildEdgeReplayQuery, buildFalsePositiveQuery, buildRaspReplayQuery, READ_SETTINGS, type Built } from "./queries";
import { exclusionProposals, orderProposals, patchProposals, toCandidates } from "./proposals";
import { edgeReplay, raspReplay, unavailableReplay } from "./replay";
import type { Proposal, ProposalsView, ReplayView } from "./types";

// SHIELD: AI Defense — WAF tuning and replay: the reads, batched and cached.
//
// Prod ClickHouse is small. One proposals read is at most: one pass over the
// last day of Edge request spans (false-positive candidates), one RASP
// attacks read, one components read, and replays for the MAX_REPLAYS most
// important proposals, each under max_execution_time 10. The result is cached
// per environment for CACHE_MS, so opening the Rules page again costs nothing;
// any other proposal is replayed when a person asks (the replay route).
//
// The cache is the one every replica shares (lib/cache/shared-json-cache.ts:
// Redis when REDIS_URL is set, else this process's memory), so N web pods
// read ClickHouse once per environment per CACHE_MS, not N times. Its key
// carries a fingerprint of the environment's rule set, so a save on any pod
// is seen on every pod at once: proposals are always made against the rules
// in force, never against rules someone has since changed.
//
// Nothing here writes anything.

export const CACHE_MS = 10 * 60_000;
export const MAX_REPLAYS = 5;
const WINDOW_HOURS = 24;

type Rows = Record<string, unknown>[];
type Env = { organisationId: string; databaseConfigId: string };

export type Readers = {
	edge: (databaseConfigId: string, build: (table: string) => Built | null) => Promise<Rows | null>;
	rasp: (databaseConfigId: string, built: Built) => Promise<Rows>;
	people: (organisationId: string) => Promise<string[]>;
	ruleSet: (databaseConfigId: string) => Promise<SecurityRule[]>;
	raspAttacks: (databaseConfigId: string, now: Date) => Promise<import("@/lib/security/rasp/attacks-shared").RaspAttackGroup[] | null>;
};

export const liveReaders: Readers = {
	edge: async (databaseConfigId, build) => {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(databaseConfigId);
		const built = build(scope.table);
		if (!built) return null;
		const { data, err } = await queryScopedTracesSql(built.sql, scope, databaseConfigId, { query_params: built.params, clickhouse_settings: READ_SETTINGS });
		if (err) throw new Error("Edge traffic could not be read.");
		return (Array.isArray(data) ? data : []) as Rows;
	},
	rasp: async (databaseConfigId, built) => {
		const { intelligenceDataCollector } = await import("@/lib/platform/common");
		const { tenantPredicate } = await import("@/lib/platform/collector/tenant");
		if (!built.sql.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: READ_SETTINGS }, "query", databaseConfigId);
		if (err) throw new Error("RASP events could not be read.");
		return (Array.isArray(data) ? data : []) as Rows;
	},
	people: async (organisationId) => {
		const { consoleAddresses } = await import("@/lib/platform/response-rules/store");
		return Array.from(await consoleAddresses(organisationId)).slice(0, 500);
	},
	ruleSet: async (databaseConfigId) => (await (await import("@/lib/security/rules/store")).getRuleSet(databaseConfigId)).set.rules,
	raspAttacks: async (databaseConfigId, now) => {
		const { getRaspAttacks } = await import("@/lib/security/rasp/attacks");
		const out = await getRaspAttacks(databaseConfigId, { start: new Date(now.getTime() - WINDOW_HOURS * 3_600_000), end: now });
		return out.unavailable ? null : out.groups;
	},
};

/** What one rule would have done over the last day. Never throws: an unreadable layer says so in the sentence. */
export async function replayRule(env: Env, rule: SecurityRule, options: { now?: Date; readers?: Readers; people?: string[] } = {}): Promise<ReplayView> {
	const now = options.now ?? new Date();
	const readers = options.readers ?? liveReaders;
	try {
		const people = options.people ?? (await readers.people(env.organisationId));
		const rows = await readers.edge(env.databaseConfigId, (table) => buildEdgeReplayQuery(table, rule, people, now));
		if (rows) return edgeReplay(rule, rows[0], WINDOW_HOURS);
		const rasp = buildRaspReplayQuery(env.databaseConfigId, rule, now);
		if (rasp) return raspReplay(rule, (await readers.rasp(env.databaseConfigId, rasp))[0], WINDOW_HOURS);
		return unavailableReplay(WINDOW_HOURS);
	} catch (err) {
		consoleLog(`WAF replay failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`);
		return unavailableReplay(WINDOW_HOURS);
	}
}

let proposalCache: SharedJsonCache | undefined;
/** For tests: a private, empty cache instead of the shared one. */
export const clearProposalCache = () => {
	proposalCache = new MemoryJsonCache();
};

/** What the proposals were made against: the rule set's content, so any save changes the key on every replica. */
export const ruleSetFingerprint = (rules: SecurityRule[]) => createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 24);

export const proposalCacheKey = (env: Env, canReadRasp: boolean, rules: SecurityRule[]) => `waf-tuning:v1:${env.databaseConfigId}:${canReadRasp ? "rasp" : "edge"}:${ruleSetFingerprint(rules)}`;

/** The environment's proposals, most important first, the top few replayed. Cached per environment and rule set, across replicas. */
export async function readProposals(env: Env, options: { now?: Date; readers?: Readers; canReadRasp?: boolean; fresh?: boolean; cache?: SharedJsonCache } = {}): Promise<ProposalsView> {
	const now = options.now ?? new Date();
	const readers = options.readers ?? liveReaders;
	const canReadRasp = options.canReadRasp !== false;
	const existing = await readers.ruleSet(env.databaseConfigId);
	return cachedJson(proposalCacheKey(env, canReadRasp, existing), CACHE_MS, () => computeProposals(env, existing, readers, canReadRasp, now), { fresh: options.fresh, cache: options.cache ?? proposalCache });
}

async function computeProposals(env: Env, existing: SecurityRule[], readers: Readers, canReadRasp: boolean, now: Date): Promise<ProposalsView> {
	const unavailable: ProposalsView["unavailable"] = [];
	const people = await readers.people(env.organisationId).catch(() => [] as string[]);
	const candidates = await readers.edge(env.databaseConfigId, (table) => buildFalsePositiveQuery(table, people, now)).catch(() => {
		unavailable.push("edge");
		return null;
	});
	let proposals: Proposal[] = exclusionProposals(toCandidates(candidates ?? []), existing);
	if (canReadRasp) {
		const groups = await readers.raspAttacks(env.databaseConfigId, now).catch(() => null);
		if (!groups) unavailable.push("rasp");
		const components = await readers.rasp(env.databaseConfigId, buildComponentsQuery(env.databaseConfigId, now)).catch(() => {
			unavailable.push("components");
			return [] as Rows;
		});
		const { matchAdvisories } = await import("@/lib/security/rasp/advisories");
		// SHIELD: virtual patching — advisories include the CVE protection feed's.
		await (await import("@/lib/security/patch-feed/catalog")).ensurePatchFeed();
		const vulnerable = matchAdvisories(components.map((c) => ({ app: String(c.app ?? ""), ecosystem: String(c.ecosystem ?? ""), name: String(c.name ?? ""), version: String(c.version ?? "") })));
		proposals = [...proposals, ...patchProposals(groups ?? [], vulnerable, existing)];
	}
	proposals = orderProposals(proposals);
	for (const p of proposals.slice(0, MAX_REPLAYS)) p.replay = await replayRule(env, p.rule, { now, readers, people });
	return { generatedAt: now.toISOString(), windowHours: WINDOW_HOURS, proposals: orderProposals(proposals), unavailable, headline: getMessage().WAF_TUNING_HEADLINE(proposals.length, proposals.filter((p) => p.kind === "exclusion").length, proposals.filter((p) => p.kind !== "exclusion").length) };
}

/** One line for the AI Defense command center. */
export async function getWafTuningSummary(env: Env, now = new Date()) {
	const view = await readProposals(env, { now });
	return { headline: view.headline, proposals: view.proposals.length, critical: view.proposals.filter((p) => p.severity === "critical").length, unavailable: view.unavailable, href: "/security/rules?suggestions=1" };
}
