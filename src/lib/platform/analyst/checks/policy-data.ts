import prisma from "@/lib/prisma";
import { normalizeVendor, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import type { EnforcementChannel, EnforcementSettings } from "@/lib/platform/collector/enforcement-settings";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { attributableProvider } from "@/lib/platform/collector/shadow-ai";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { OUTCOME_SQL } from "@/lib/platform/compliance/guard-events";
import { DETECTION_ALERT_KIND, previewDefinition } from "@/lib/platform/detections/run";
import { storedDefinition } from "@/lib/platform/detections/parse";
import type { DetectionDefinition, DetectionMatch } from "@/lib/platform/detections/types";
import { getApprovedModelsPolicy, type ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import type { CheckContext, CheckWindow } from "./types";
import { DAY_MS } from "./types";

// What the policy tuning checks read: how the environment's enforcement
// policy, approved list and detection rules behaved. Every collector query
// carries the tenant predicate (readCollector refuses one without it), bounds
// its window from dates made here, and is LIMITed; Prisma reads are limited to
// the environment. Nothing read here names a value that was caught: guard
// events hold only kinds and outcomes for these counts.

export const POLICY_ROW_LIMIT = 5_000;
/** Detection rules backtested per scan: each is a 30-day preview against ClickHouse. */
export const MAX_BACKTESTS = 3;

const str = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));

const range = (tenantId: string, column: string, window: CheckWindow) =>
	`${tenantPredicate(tenantId)} AND ${column} >= ${ch(window.start)} AND ${column} <= ${ch(window.end)}`;

/** The guard's source, as the enforcement policy's channel. The SDK has no channel in the policy. */
export const CHANNEL_OF_SOURCE: Record<string, EnforcementChannel> = { extension: "browser", proxy: "proxy", coding_agent: "coding_agents" };

// ------------------------------------------------------------------ guards

export type GuardStat = {
	channel: EnforcementChannel;
	kind: string;
	/** Warned, and the person stopped (or has not said). */
	warned: number;
	/** Warned, then sent anyway with a reason. */
	sentAnyway: number;
	blocked: number;
	masked: number;
	total: number;
	people: number;
};

/** Sensitive-data decisions per channel and kind; AI-tool and approved-model decisions are not about data and are left out. */
export async function guardStats(tenantId: string, window: CheckWindow): Promise<GuardStat[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT source, kind, countIf(o = 'warned') AS warned, countIf(o = 'warned-sent') AS sent_anyway,
			countIf(o = 'blocked') AS blocked, countIf(o = 'redacted') AS masked, count() AS total,
			uniqExactIf(user_name, user_name != '') AS people
		FROM (
			SELECT source, arrayJoin(splitByChar(',', kinds)) AS kind, ${OUTCOME_SQL} AS o, user_name
			FROM ${COLLECTOR_TABLES.guardEvents} FINAL
			WHERE ${range(tenantId, "occurred_at", window)}
				AND guard_name NOT IN ('ai-tools', 'approved-models', 'ai-accounts') AND target != 'site' AND kinds != ''
		)
		WHERE kind != ''
		GROUP BY source, kind
		LIMIT ${POLICY_ROW_LIMIT}`,
		tenantId
	);
	const out: GuardStat[] = [];
	for (const r of rows) {
		const channel = CHANNEL_OF_SOURCE[str(r.source)];
		if (!channel) continue;
		out.push({
			channel,
			kind: str(r.kind),
			warned: num(r.warned),
			sentAnyway: num(r.sent_anyway),
			blocked: num(r.blocked),
			masked: num(r.masked),
			total: num(r.total),
			people: num(r.people),
		});
	}
	return out;
}

// ---------------------------------------------------------- channel in use

export type ChannelUse = Record<EnforcementChannel, { devices: number; events: number; responses: number }>;

/** Whether each channel was in use: enrolled extensions and proxies seen, any guard decision from it, coding-agent usage. */
export async function channelUse(tenantId: string, window: CheckWindow): Promise<ChannelUse> {
	const [devices, events, usage] = await Promise.all([
		prisma.collectorDevice.findMany({
			where: { databaseConfigId: tenantId, revokedAt: null, lastSeenAt: { gte: window.start } },
			select: { kind: true },
			take: POLICY_ROW_LIMIT,
		}),
		readCollector<Record<string, unknown>>(
			`SELECT source, count() AS events FROM ${COLLECTOR_TABLES.guardEvents} FINAL
			WHERE ${range(tenantId, "occurred_at", window)} GROUP BY source LIMIT 20`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT count() AS responses FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${range(tenantId, "timestamp", window)} AND tool != '' LIMIT 1`,
			tenantId
		),
	]);
	const use: ChannelUse = {
		browser: { devices: 0, events: 0, responses: 0 },
		proxy: { devices: 0, events: 0, responses: 0 },
		coding_agents: { devices: 0, events: 0, responses: num(usage[0]?.responses) },
	};
	for (const d of devices) {
		if (d.kind === "browser") use.browser.devices += 1;
		else if (d.kind === "proxy") use.proxy.devices += 1;
		else use.coding_agents.devices += 1;
	}
	for (const r of events) {
		const channel = CHANNEL_OF_SOURCE[str(r.source)];
		if (channel) use[channel].events += num(r.events);
	}
	return use;
}

// --------------------------------------------------------------- models

export type ModelUse = { vendor: string; model: string; tool: string; days: number; recentDays: number; responses: number; people: number };

export const RECENT_DAYS = 14;

/** Models reported by coding tools: on how many days each was used, in the window and in the last fortnight. */
export async function modelUse(tenantId: string, window: CheckWindow): Promise<ModelUse[]> {
	const recent = new Date(Math.max(window.start.getTime(), window.end.getTime() - RECENT_DAYS * DAY_MS));
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT tool, model, uniqExact(toDate(timestamp)) AS days,
			uniqExactIf(toDate(timestamp), timestamp >= ${ch(recent)}) AS recent_days,
			count() AS responses, uniqExactIf(user_name, user_name != '') AS people
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${range(tenantId, "timestamp", window)} AND tool != '' AND model != ''
		GROUP BY tool, model
		LIMIT ${POLICY_ROW_LIMIT}`,
		tenantId
	);
	return rows.map((r) => ({
		tool: str(r.tool),
		model: str(r.model),
		vendor: vendorForTool(str(r.tool)),
		days: num(r.days),
		recentDays: num(r.recent_days),
		responses: num(r.responses),
		people: num(r.people),
	}));
}

/** The providers and models in use over the window, for pruning the approved list. */
export async function usedProvidersAndModels(tenantId: string, window: CheckWindow): Promise<{ vendors: string[]; models: string[] }> {
	const [usage, network] = await Promise.all([
		readCollector<Record<string, unknown>>(
			`SELECT tool, model FROM ${COLLECTOR_TABLES.usage} FINAL
			WHERE ${range(tenantId, "timestamp", window)} AND tool != ''
			GROUP BY tool, model LIMIT ${POLICY_ROW_LIMIT}`,
			tenantId
		),
		readCollector<Record<string, unknown>>(
			`SELECT provider, key_fingerprints != '' AS has_key FROM ${COLLECTOR_TABLES.networkObservations} FINAL
			WHERE ${tenantPredicate(tenantId)} AND last_seen >= ${ch(window.start)} AND first_seen <= ${ch(window.end)} AND provider != ''
			GROUP BY provider, has_key LIMIT ${POLICY_ROW_LIMIT}`,
			tenantId
		),
	]);
	const vendors = new Set<string>();
	const models = new Set<string>();
	for (const r of usage) {
		vendors.add(vendorForTool(str(r.tool)));
		if (str(r.model)) models.add(str(r.model).toLowerCase());
	}
	for (const r of network) {
		const vendor = attributableProvider(str(r.provider), num(r.has_key) === 1);
		if (vendor) vendors.add(normalizeVendor(vendor));
	}
	return { vendors: Array.from(vendors), models: Array.from(models) };
}

// ------------------------------------------------------------ detections

export type DetectionRuleStat = {
	id: string;
	name: string;
	definition: DetectionDefinition;
	cooldownMinutes: number;
	alerts: number;
	noise: number;
	useful: number;
};

/** Enabled detection rules with the alerts they raised in the window and the feedback on those alerts' findings. */
export async function detectionStats(tenantId: string, window: CheckWindow): Promise<DetectionRuleStat[]> {
	const rules = await prisma.detectionRule.findMany({
		where: { databaseConfigId: tenantId, enabled: true },
		select: { id: true, name: true, definition: true, cooldownMinutes: true },
		take: 500,
	});
	if (!rules.length) return [];
	const alerts = await prisma.alertEvent.findMany({
		where: { databaseConfigId: tenantId, kind: DETECTION_ALERT_KIND, firedAt: { gte: window.start } },
		select: { id: true, attributes: true },
		take: 20_000,
	});
	const ruleOfAlert = new Map<string, string>();
	const counts = new Map<string, { alerts: number; noise: number; useful: number }>();
	for (const a of alerts) {
		const ruleId = a.attributes && typeof a.attributes === "object" ? String((a.attributes as Record<string, unknown>).ruleId ?? "") : "";
		if (!ruleId) continue;
		ruleOfAlert.set(a.id, ruleId);
		const c = counts.get(ruleId) ?? { alerts: 0, noise: 0, useful: 0 };
		c.alerts += 1;
		counts.set(ruleId, c);
	}
	if (ruleOfAlert.size) {
		const feedback = await prisma.analystFinding.findMany({
			where: { databaseConfigId: tenantId, alertEventId: { in: Array.from(ruleOfAlert.keys()) }, feedback: { in: ["useful", "noise"] } },
			select: { alertEventId: true, feedback: true },
			take: 20_000,
		});
		for (const f of feedback) {
			const ruleId = f.alertEventId ? ruleOfAlert.get(f.alertEventId) : undefined;
			const c = ruleId ? counts.get(ruleId) : undefined;
			if (!c) continue;
			if (f.feedback === "noise") c.noise += 1;
			else c.useful += 1;
		}
	}
	const out: DetectionRuleStat[] = [];
	for (const r of rules) {
		const definition = storedDefinition(r.definition);
		if (!definition) continue;
		const c = counts.get(r.id) ?? { alerts: 0, noise: 0, useful: 0 };
		out.push({ id: r.id, name: r.name, definition, cooldownMinutes: r.cooldownMinutes, ...c });
	}
	return out;
}

/** What a rule matched over the last 30 days: the detection engine's own preview, never acted on. */
export async function backtestMatches(tenantId: string, definition: DetectionDefinition, now: Date): Promise<DetectionMatch[]> {
	const preview = await previewDefinition(tenantId, definition, "30d", now);
	return preview.matches;
}

// -------------------------------------------------------------- the lot

export type PolicyData = {
	settings: EnforcementSettings;
	guards: GuardStat[];
	use: ChannelUse;
};

/** The environment's effective enforcement policy, read once a scan. */
export const memoEnforcement = (ctx: CheckContext) => ctx.memo("effective-enforcement", () => effectiveEnforcementPolicy(ctx.databaseConfigId));

/** The effective enforcement policy, the guards' decisions and the channels' use: shared by several policy checks in a scan. */
export const memoPolicyData = (ctx: CheckContext, window: CheckWindow): Promise<PolicyData> =>
	ctx.memo(`policy-data:${window.start.getTime()}`, async () => {
		const [effective, guards, use] = await Promise.all([
			memoEnforcement(ctx),
			guardStats(ctx.databaseConfigId, window),
			channelUse(ctx.databaseConfigId, window),
		]);
		return { settings: effective.settings, guards, use };
	});

export const memoApprovedPolicy = (ctx: CheckContext): Promise<ApprovedModelsPolicy> =>
	ctx.memo("approved-models-policy", () => getApprovedModelsPolicy(ctx.databaseConfigId));
