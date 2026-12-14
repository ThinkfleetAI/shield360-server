// SHIELD: virtual patching — automatic promotion monitor -> block, the plan
// and the step back. Pure (promote-run.ts reads and writes).
//
// Opt-in per environment (autoPromote "kev", default off). A protection the
// Known CVEs screen or automatic protection switched on in monitor is raised
// to block only when every one of these holds:
//
//   - it is in monitor, and has been for PROMOTE_MIN_MONITOR_DAYS (14) days
//     (modeSince: the record's last change of mode);
//   - its advisory is on CISA's Known Exploited Vulnerabilities list, and
//     still open on the app;
//   - its layer is "edge": the advisory's own rule packs, which have a
//     mode per pack, so one CVE's pack is raised and nothing else. Never
//     "sdk": the SDK has one virtual patch mode per app, so raising it would
//     also block every SDK patch added to the app later, with no monitor
//     period (SHIELD: virtual patching — SDK patches wait for per-rule SDK
//     modes, sdk_waits_for_per_rule_modes; promote-run.ts steps back the ones
//     the old rule raised). Never "sdk_class": that switches a whole attack
//     class of the app. Never an advisory whose attack classes include one
//     that never blocks (XSS, NEVER_BLOCKS) or whose Edge classes are CRS 941
//     (XSS);
//   - the app is behind Edge (it has Edge routes) AND its SDK reports the
//     package at runtime: block needs both layers in front of it;
//   - real traffic: the counting ran (stored day counts on at least
//     PROMOTE_MIN_COUNTED_DAYS of the last 14 days, so silence is not a gap)
//     and the rule matched at least PROMOTE_MIN_MONITORED (1) real attempt
//     in monitor over those days. Why this threshold: a monitored match is
//     the only evidence per protection that the rule fires on this app's
//     real requests; 14 days of matches that nobody marked as a false
//     positive is the signal a reviewer would act on. Request volume on the
//     matched routes is not counted per protection, so it is not used;
//   - zero false-positive signals since the record was created: no allow or
//     dismiss decision in force in the RASP decision queue for the app on
//     the SDK's virtual patches (attack "virtual_patch": the app's SDK patch
//     mode covers every virtual patch of the app, so any of its rules counts),
//     and no Edge WAF exclusion or rules-engine disable/allow rule touching
//     any of the pack's rule ids (anywhere: a pack is on environment wide);
//   - it was not stepped back automatically in the last
//     PROMOTE_COOLDOWN_DAYS (30) days;
//   - SHIELD: virtual patching — it is verified: a red team verification run
//     fired a safe rendition of the CVE's own exploit samples at the app and
//     the patch recorded every one (verification.ts), for the rules in force
//     now and within the last 30 days. A patch never proven to see its
//     exploit is never trusted to block it.
//
// Riskiest first (riskOrder), at most PROMOTE_MAX_PER_RUN (20) per run.
//
// Step back (demote) to monitor, only for protections promotion raised: a
// new allow or dismiss decision on the app's virtual patches (queue-store.ts
// calls demoteOnDecision), or a spike: blocked requests from more than
// PROMOTE_SPIKE_CLIENTS (20) distinct clients within one hour on an Edge
// protection (spikeQuery; the SDK reports no clients, so for the sdk layer
// decisions are the signal). SHIELD: virtual patching — and every sdk
// protection the old app-wide rule promoted (sdk_auto_promotion_retired,
// promote-run.ts), unless a person holds a block on the app's SDK patches.

import { NEVER_BLOCKS, type RaspAttackType } from "@/lib/security/rasp/types";
import { riskOrder } from "./auto-protect";
import type { StatTarget } from "./effectiveness";
import { isEdgeAsset, sdkCovers, SDK_GUARD_LAYER, type Exposure } from "./exposure";

/** SHIELD: virtual patching — the key of a protection's verification (as verification.ts verificationKey; kept here so promote.ts stays free of server imports). */
export const verificationKey = (advisory: string, asset: string, layer: string) => `${advisory}|${asset}|${layer}`;

export const PROMOTE_MIN_MONITOR_DAYS = 14;
export const PROMOTE_MIN_COUNTED_DAYS = 13;
export const PROMOTE_MIN_MONITORED = 1;
export const PROMOTE_COOLDOWN_DAYS = 30;
export const PROMOTE_MAX_PER_RUN = 20;
export const PROMOTE_SPIKE_CLIENTS = 20;
/** The hours a spike read looks back: the run's interval (6 hours) and one more. */
export const PROMOTE_SPIKE_HOURS = 7;
export const PROMOTE_LAYERS = ["edge", "sdk"] as const;
export type PromoteLayer = (typeof PROMOTE_LAYERS)[number];
/** The RASP queue's attack for the SDK's virtual patches. */
export const VIRTUAL_PATCH_ATTACK = "virtual_patch";
/** Queue decisions that say an attempt was not an attack. */
export const FALSE_POSITIVE_ACTIONS = ["allow", "dismiss"] as const;

const DAY_MS = 86_400_000;
/** CRS's XSS group. */
const XSS_EDGE_GROUP = "941";

export type PromoteRecord = { id: string; advisory: string; asset: string; layer: string; mode: string; createdAt: Date; modeSince: Date; demotedAt: Date | null };
export type DecisionSignal = { app: string; attack: string; rule: string; action: string; createdAt: Date };
export type PromoteSignals = {
	appRoutes: Record<string, string[]>;
	/** Per protection id: days with a stored count and monitored attempts, over the last 14 days. */
	stats: Map<string, { days: number; monitored: number }>;
	/** False-positive decisions in force (allow, dismiss) of the environment. */
	decisions: DecisionSignal[];
	/** Rule ids an Edge WAF exclusion or a rules-engine disable/allow rule touches. */
	excludedRuleIds: Set<number>;
	/** SHIELD: virtual patching — protections with a current "verified" (verification.ts verificationKey); absent: none. */
	verified?: Set<string>;
};

export type SkipReason =
	| "not_monitor"
	| "layer"
	| "no_exposure"
	| "not_kev"
	| "xss"
	| "too_young"
	| "recently_demoted"
	| "not_behind_edge"
	| "no_sdk"
	| "no_traffic"
	| "false_positive"
	| "waf_exclusion"
	/** SHIELD: virtual patching — the SDK patch mode is one per app: sdk protections are not promoted until the SDKs have per-rule modes. */
	| "sdk_waits_for_per_rule_modes"
	/** SHIELD: virtual patching — no current verification run proved the patch sees its own exploit (verification.ts). */
	| "not_verified";

export type PromoteItem = { id: string; advisory: string; asset: string; layer: PromoteLayer };
export type PromotePlan = { items: PromoteItem[]; skipped: { id: string; reason: SkipReason }[]; deferred: number };

const isPromoteLayer = (layer: string): layer is PromoteLayer => (PROMOTE_LAYERS as readonly string[]).includes(layer);
const isFalsePositive = (action: string) => (FALSE_POSITIVE_ACTIONS as readonly string[]).includes(action);

/** Whether an advisory is XSS (or any class that never blocks), at either layer. */
export function isNeverBlockAdvisory(e: Pick<Exposure, "generic">): boolean {
	return (e.generic?.sdk ?? []).some((t) => NEVER_BLOCKS.has(t as RaspAttackType)) || (e.generic?.edge ?? []).some((c) => c.group === XSS_EDGE_GROUP);
}

/** A false-positive decision that speaks to this protection: the app's SDK virtual patches, decided since it was created. */
export function decisionMatches(d: DecisionSignal, record: Pick<PromoteRecord, "asset" | "layer" | "createdAt">): boolean {
	return record.layer === "sdk" && isFalsePositive(d.action) && d.app === record.asset && d.attack === VIRTUAL_PATCH_ATTACK && d.createdAt.getTime() >= record.createdAt.getTime();
}

/** Why one record may not be promoted now, or null when it may. */
export function promoteBlocker(record: PromoteRecord, exposure: Exposure | undefined, signals: PromoteSignals, now: Date): SkipReason | null {
	if (record.mode !== "monitor") return "not_monitor";
	// SHIELD: CVE function guards — monitor-only, like the SDK patches: they wait for per-rule SDK modes.
	if (record.layer === SDK_GUARD_LAYER) return "sdk_waits_for_per_rule_modes";
	if (!isPromoteLayer(record.layer)) return "layer";
	if (record.layer === "sdk") return "sdk_waits_for_per_rule_modes";
	const asset = exposure?.assets.find((a) => a.name === record.asset);
	// SHIELD: virtual patching, OS layer — an Edge pack on an OS package's workload is promoted like an app's.
	if (!exposure || exposure.resolved || !asset || !isEdgeAsset(asset) || asset.status !== "affected") return "no_exposure";
	if (!exposure.kev) return "not_kev";
	if (isNeverBlockAdvisory(exposure)) return "xss";
	if (now.getTime() - record.modeSince.getTime() < PROMOTE_MIN_MONITOR_DAYS * DAY_MS) return "too_young";
	if (record.demotedAt && now.getTime() - record.demotedAt.getTime() < PROMOTE_COOLDOWN_DAYS * DAY_MS) return "recently_demoted";
	if (!(signals.appRoutes[record.asset]?.length ?? 0)) return "not_behind_edge";
	// A workload is seen running by its controller's OS inventory, not by an SDK.
	if (asset.kind === "app" && !sdkCovers(asset)) return "no_sdk";
	const stat = signals.stats.get(record.id);
	if (!stat || stat.days < PROMOTE_MIN_COUNTED_DAYS || stat.monitored < PROMOTE_MIN_MONITORED) return "no_traffic";
	if (signals.decisions.some((d) => decisionMatches(d, record))) return "false_positive";
	if (record.layer === "edge" && exposure.protections.edge.some((p) => p.ruleIds.some((id) => signals.excludedRuleIds.has(id)))) return "waf_exclusion";
	if (!signals.verified?.has(verificationKey(record.advisory, record.asset, record.layer))) return "not_verified";
	return null;
}

/**
 * What to promote now: riskiest first, capped. Only Edge packs: they have a
 * mode per pack, so each is judged and raised on its own. An sdk record is
 * never a candidate (promoteBlocker: sdk_waits_for_per_rule_modes).
 */
export function planPromotions(records: PromoteRecord[], exposures: Exposure[], signals: PromoteSignals, now: Date, max = PROMOTE_MAX_PER_RUN): PromotePlan {
	const byAdvisory = new Map(exposures.map((e) => [e.advisory, e]));
	const skipped: PromotePlan["skipped"] = [];
	const ready: { record: PromoteRecord; exposure: Exposure }[] = [];
	for (const r of records) {
		const e = byAdvisory.get(r.advisory);
		const reason = promoteBlocker(r, e, signals, now);
		if (reason || !e) skipped.push({ id: r.id, reason: reason ?? "no_exposure" });
		else ready.push({ record: r, exposure: e });
	}
	ready.sort((x, y) => riskOrder(x.exposure, y.exposure) || x.record.asset.localeCompare(y.record.asset));
	const items: PromoteItem[] = ready.slice(0, max).map(({ record }) => ({ id: record.id, advisory: record.advisory, asset: record.asset, layer: record.layer as PromoteLayer }));
	return { items, skipped, deferred: Math.max(0, ready.length - max) };
}

/** The rule ids an Edge WAF exclusion or an enabled rules-engine disable/allow rule for a managed rule touches. */
export function excludedRuleIdsOf(
	exclusions: { rules: number[] }[] | null | undefined,
	rules: { enabled: boolean; threat: { kind: string; ruleId?: number }; action: { type: string } }[] | null | undefined
): Set<number> {
	const out = new Set<number>();
	for (const x of exclusions ?? []) for (const id of x.rules) out.add(id);
	for (const r of rules ?? []) {
		if (r.enabled && r.threat.kind === "managed_rule" && typeof r.threat.ruleId === "number" && (r.action.type === "disable" || r.action.type === "allow")) out.add(r.threat.ruleId);
	}
	return out;
}

/** The day counts of the last 14 days per protection, from stored rows. */
export function statSignals(rows: { protectionId: string; day: Date | string; monitored: number }[], now: Date): Map<string, { days: number; monitored: number }> {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const from = new Date(today - (PROMOTE_MIN_MONITOR_DAYS - 1) * DAY_MS).toISOString().slice(0, 10);
	const out = new Map<string, { days: number; monitored: number; seen: Set<string> }>();
	for (const r of rows) {
		const day = typeof r.day === "string" ? r.day.slice(0, 10) : r.day.toISOString().slice(0, 10);
		if (day < from) continue;
		const s = out.get(r.protectionId) ?? { days: 0, monitored: 0, seen: new Set<string>() };
		if (!s.seen.has(day)) {
			s.seen.add(day);
			s.days += 1;
		}
		s.monitored += Math.max(0, Math.floor(Number(r.monitored)) || 0);
		out.set(r.protectionId, s);
	}
	return new Map(Array.from(out.entries()).map(([id, s]) => [id, { days: s.days, monitored: s.monitored }]));
}

// ----------------------------------------------------------- the step back

export type DemoteReason = "decision" | "spike" | "sdk_auto_promotion_retired";

const attr = (k: string) => `SpanAttributes['${k}']`;
const IP = `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, splitByChar('/', ${attr("shield360.edge.client.network")})[1])`;

/**
 * Edge requests blocked by each promoted protection's pack rules, as distinct
 * clients per hour (p: 1-based index into the targets passed), only the
 * hours over the spike threshold. Null when no target is at Edge. Bounded.
 */
export function spikeQuery(table: string, targets: StatTarget[], start: Date, end: Date): { sql: string; params: Record<string, unknown>; targets: StatTarget[] } | null {
	const edge = targets.filter((t) => t.layer === "edge");
	if (!edge.length) return null;
	const matched = `arrayMap(a -> splitByChar(',', a['shield360.edge.waf.rules']), arrayFilter(a -> a['shield360.edge.waf.rules'] != '', Events.Attributes))`;
	const blockedEv = `arrayMap(a -> a['shield360.edge.decision'] = 'blocked', arrayFilter(a -> a['shield360.edge.waf.rules'] != '', Events.Attributes))`;
	const sql = `SELECT hour, p, uniqExact(ip) AS clients FROM (
			SELECT toStartOfHour(Timestamp) AS hour, ${IP} AS ip, ${attr("shield360.rasp.app")} AS app, ${matched} AS matched, ${blockedEv} AS blocked_ev,
				arrayJoin(arrayFilter(i -> {apps:Array(String)}[i] = app AND arrayExists((r, b) -> b AND hasAny(r, {keys:Array(Array(String))}[i]), matched, blocked_ev), range(1, length({apps:Array(String)}) + 1))) AS p
			FROM ${table}
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${attr("shield360.edge.request_id")} != ''
				AND ${attr("shield360.rasp.app")} IN {apps:Array(String)} AND arrayExists(a -> a['shield360.edge.decision'] = 'blocked', Events.Attributes)
		) WHERE ip != '' GROUP BY hour, p HAVING clients > {threshold:UInt32} ORDER BY p, hour LIMIT ${edge.length * (PROMOTE_SPIKE_HOURS + 1)}`;
	return {
		sql,
		params: { apps: edge.map((t) => t.asset), keys: edge.map((t) => t.keys), start: Math.floor(start.getTime() / 1000), end: Math.ceil(end.getTime() / 1000), threshold: PROMOTE_SPIKE_CLIENTS },
		targets: edge,
	};
}

/** The protection ids whose blocked requests came from more than the threshold of distinct clients in one hour. */
export function spikedProtections(targets: StatTarget[], rows: Record<string, unknown>[]): string[] {
	const out = new Set<string>();
	for (const r of rows) {
		const p = Math.floor(Number(r.p));
		if (!Number.isInteger(p) || p < 1 || p > targets.length) continue;
		if (Math.floor(Number(r.clients)) > PROMOTE_SPIKE_CLIENTS) out.add(targets[p - 1].protectionId);
	}
	return Array.from(out);
}
