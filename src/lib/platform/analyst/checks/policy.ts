import getMessage from "@/constants/messages";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";
import { AI_GUARD_KINDS, isAiGuardKind } from "@/lib/platform/collector/ai-guard";
import {
	CHANNEL_ACTIONS,
	ENFORCEMENT_CHANNELS,
	channelDefault,
	sensitiveAction,
	sensitiveKey,
	sensitiveSource,
	type EnforcementChannel,
} from "@/lib/platform/collector/enforcement-settings";
import { POLICY_LINKS, policyTabLink, POLICY_TABS } from "@/lib/platform/collector/policy-links";
import { detectionHref } from "@/lib/platform/detections/run";
import type { DetectionDefinition, DetectionMatch } from "@/lib/platform/detections/types";
import { LIMITS } from "@/lib/platform/detections/types";
import { isApproved, type ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import type { SuggestionOption } from "../types";
import {
	backtestMatches,
	detectionStats,
	MAX_BACKTESTS,
	memoApprovedPolicy,
	memoEnforcement,
	memoPolicyData,
	modelUse,
	RECENT_DAYS,
	usedProvidersAndModels,
	type DetectionRuleStat,
	type ModelUse,
	type PolicyData,
} from "./policy-data";
import type { CheckDefinition, CheckHit } from "./types";

// Policy tuning: how the environment's policies actually behaved, and the
// change that would make each one work better — never applied by the analyst.
// Each suggestion carries its options; "Apply" opens the screen that makes the
// change with it filled in (suggestions.ts), and a person with that screen's
// permission saves it through the screen's own audited route.
//
//   warnings_sent_anyway        a kind of sensitive data whose warnings mostly end
//                           in "sent anyway": mask it or block it. A kind that
//                           is blocked is working as intended and is left be.
//   dormant_warnings       warnings set for kinds that never fired in a month
//                           on a channel in use: noted, low severity
//   unapproved_model_in_daily_use  a model used nearly every day that the approved
//                           list does not cover while the mode is off or warn:
//                           approve it, or block what is not approved
//   unused_approved_entries approved providers and models nobody used in 90 days
//   noisy_detection_rule    a detection rule people mark as noise, or that
//                           fires constantly: raise its threshold or cooldown,
//                           with a 30-day backtest from the rule's own preview
//   unprotected_channel     a channel in use with sensitive-data protection off

export const POLICY_THRESHOLDS = {
	/** Share of warnings that ended in "sent anyway", and the warnings needed before the share means anything. */
	sentAnywayShare: 0.6,
	sentAnywayMinWarnings: 20,
	/** Days in the last fortnight a model must be used on to count as used daily. */
	dailyModelDays: 10,
	/** Noise votes, and how many times the useful votes they must outnumber. */
	noiseVotes: 3,
	noiseRatio: 2,
	/** Alerts in 30 days that count as firing constantly: three a day. */
	constantAlerts: 90,
	/** The cooldown a constantly firing rule is offered, at least. */
	minSuggestedCooldown: 240,
} as const;

const WINDOW_DAYS = 30;
const PRUNE_DAYS = 90;

const channelLabel = (channel: string) => getMessage().CENTRAL_POLICY_CHANNEL_LABELS[channel] ?? channel;
const kindLabel = (kind: string) => getMessage().COLLECTOR_POLICY_AI_KIND_LABELS[kind] ?? kind;
const pct = (share: number) => Math.round(share * 100);

const policiesLink = () => ({ label: getMessage().ANALYST_CHECK_LINK_POLICIES, href: POLICY_LINKS.sensitiveData });
const violationsLink = () => ({ label: getMessage().ANALYST_CHECK_LINK_VIOLATIONS, href: policyTabLink(POLICY_TABS.violations) });

// --------------------------------------------------------- warn → sent anyway

export function sentAnywayHits(data: PolicyData): CheckHit[] {
	const m = getMessage();
	const t = POLICY_THRESHOLDS;
	const hits: CheckHit[] = [];
	for (const g of data.guards) {
		if (!isAiGuardKind(g.kind)) continue;
		// Only a kind that is warned: a blocked kind whose people retry without the value is the block working.
		if (sensitiveAction(data.settings, g.channel, g.kind) !== "warn") continue;
		const warnings = g.warned + g.sentAnyway;
		if (warnings < t.sentAnywayMinWarnings) continue;
		const share = g.sentAnyway / warnings;
		if (share < t.sentAnywayShare) continue;
		const key = sensitiveKey(g.channel, g.kind);
		const options: SuggestionOption[] = CHANNEL_ACTIONS[g.channel]
			.filter((action) => action === "mask" || action === "block")
			.map((action) => ({ id: action, change: { target: "enforcement", set: { [key]: action } } }));
		hits.push({
			subjectKey: `${g.channel}|${g.kind}`,
			severity: share >= 0.8 ? "warning" : "info",
			confidence: warnings >= t.sentAnywayMinWarnings * 3 ? "high" : "medium",
			render: () => ({
				title: m.ANALYST_POLICY_SENT_ANYWAY_TITLE(kindLabel(g.kind), channelLabel(g.channel), pct(share)),
				summary: m.ANALYST_POLICY_SENT_ANYWAY_SUMMARY({
					kind: kindLabel(g.kind),
					channel: channelLabel(g.channel),
					warnings,
					sentAnyway: g.sentAnyway,
					share: pct(share),
					people: g.people,
					days: WINDOW_DAYS,
					canMask: options.some((o) => o.id === "mask"),
				}),
			}),
			counts: [
				{ label: m.ANALYST_CHECK_COUNT_WARNINGS, value: warnings },
				{ label: m.ANALYST_CHECK_COUNT_SENT_ANYWAY, value: g.sentAnyway },
				{ label: m.ANALYST_CHECK_COUNT_PEOPLE, value: g.people },
			],
			links: [violationsLink()],
			suggestion: { options },
			// Moves when the share crosses a tenth, not when a few more events arrive.
			fingerprint: `${g.channel}|${g.kind}|${Math.floor(share * 10)}`,
		});
	}
	return hits;
}

// ------------------------------------------------------------- dormant warns

const channelInUse = (data: PolicyData, channel: EnforcementChannel) => {
	const u = data.use[channel];
	return u.devices + u.events + u.responses > 0;
};

export function dormantHits(data: PolicyData): CheckHit[] {
	const m = getMessage();
	const fired = new Set(data.guards.filter((g) => g.total > 0).map((g) => `${g.channel}|${g.kind}`));
	const hits: CheckHit[] = [];
	for (const channel of ENFORCEMENT_CHANNELS) {
		if (!channelInUse(data, channel)) continue;
		// Warnings set for a kind on purpose: a channel's default covers every kind and says nothing about one.
		const dormant = AI_GUARD_KINDS.filter(
			(kind) => sensitiveAction(data.settings, channel, kind) === "warn" && sensitiveSource(data.settings, channel, kind).cell !== "default" && !fired.has(`${channel}|${kind}`)
		);
		if (!dormant.length) continue;
		const names = dormant.map(kindLabel);
		hits.push({
			subjectKey: `dormant|${channel}`,
			severity: "info",
			confidence: "medium",
			render: () => ({
				title: m.ANALYST_POLICY_DORMANT_TITLE(channelLabel(channel), dormant.length),
				summary: m.ANALYST_POLICY_DORMANT_SUMMARY(channelLabel(channel), names.map((n) => `- ${n}`).join("\n"), WINDOW_DAYS),
			}),
			counts: [{ label: m.ANALYST_CHECK_COUNT_DORMANT_KINDS, value: dormant.length }],
			fingerprint: [...dormant].sort().join(","),
		});
	}
	return hits;
}

// --------------------------------------------------------- channel unprotected

export function unprotectedHits(data: PolicyData): CheckHit[] {
	const m = getMessage();
	const hits: CheckHit[] = [];
	for (const channel of ENFORCEMENT_CHANNELS) {
		if (!channelInUse(data, channel)) continue;
		if (channelDefault(data.settings, channel) !== "off") continue;
		if (AI_GUARD_KINDS.some((kind) => sensitiveAction(data.settings, channel, kind) !== "off")) continue;
		const u = data.use[channel];
		hits.push({
			subjectKey: `unprotected|${channel}`,
			severity: "warning",
			confidence: "high",
			render: () => ({
				title: m.ANALYST_POLICY_UNPROTECTED_TITLE(channelLabel(channel)),
				summary: m.ANALYST_POLICY_UNPROTECTED_SUMMARY({ channel: channelLabel(channel), devices: u.devices, events: u.events, responses: u.responses, days: WINDOW_DAYS }),
			}),
			counts: [
				{ label: m.ANALYST_CHECK_COUNT_DEVICES, value: u.devices },
				...(channel === "coding_agents" ? [{ label: m.ANALYST_CHECK_COUNT_RESPONSES, value: u.responses }] : []),
			],
			suggestion: { options: [{ id: "warn", change: { target: "enforcement", set: { [sensitiveKey(channel, "default")]: "warn" } } }] },
			fingerprint: channel,
		});
	}
	return hits;
}

// ------------------------------------------------------ unapproved daily model

export type ModelData = { policy: ApprovedModelsPolicy; mode: string; models: ModelUse[] };

export function unapprovedModelHits(data: ModelData): CheckHit[] {
	const m = getMessage();
	const { policy, mode } = data;
	if (!policy.enabled || !policy.providers.length || (mode !== "off" && mode !== "warn")) return [];
	// One row per provider and model, whichever tool reported it: the most days any tool saw.
	const byModel = new Map<string, ModelUse>();
	for (const row of data.models) {
		const key = `${row.vendor}|${row.model.toLowerCase()}`;
		const seen = byModel.get(key);
		if (!seen) byModel.set(key, { ...row });
		else {
			seen.days = Math.max(seen.days, row.days);
			seen.recentDays = Math.max(seen.recentDays, row.recentDays);
			seen.responses += row.responses;
			seen.people = Math.max(seen.people, row.people);
		}
	}
	const hits: CheckHit[] = [];
	for (const row of Array.from(byModel.values())) {
		if (row.recentDays < POLICY_THRESHOLDS.dailyModelDays) continue;
		if (isApproved(policy, row.vendor, row.model)) continue;
		const model = row.model.toLowerCase();
		const providerListed = policy.providers.includes(row.vendor);
		const options: SuggestionOption[] = [
			{
				id: "approve",
				change: {
					target: "approved_models",
					addProviders: providerListed ? [] : [row.vendor],
					// With no models listed a provider is approved as a whole; with some, the model is listed too.
					addModels: policy.models.length ? [model] : [],
					removeProviders: [],
					removeModels: [],
				},
			},
			{ id: "block", change: { target: "enforcement", set: { approvedModelsMode: "block" } } },
		];
		hits.push({
			subjectKey: `${row.vendor}|${model}`,
			severity: "warning",
			confidence: "high",
			render: () => ({
				title: m.ANALYST_POLICY_UNAPPROVED_MODEL_TITLE(row.model, row.vendor),
				summary: m.ANALYST_POLICY_UNAPPROVED_MODEL_SUMMARY({
					model: row.model,
					vendor: row.vendor,
					recentDays: row.recentDays,
					recentWindow: RECENT_DAYS,
					responses: row.responses,
					people: row.people,
					days: WINDOW_DAYS,
					mode,
				}),
			}),
			counts: [
				{ label: m.ANALYST_CHECK_COUNT_DAYS_USED, value: row.recentDays },
				{ label: m.ANALYST_CHECK_COUNT_RESPONSES, value: row.responses },
				{ label: m.ANALYST_CHECK_COUNT_PEOPLE, value: row.people },
			],
			links: [{ label: m.ANALYST_CHECK_LINK_APPROVED_MODELS, href: COLLECTION_LINKS.approvedModels }],
			suggestion: { options },
			fingerprint: `${row.vendor}|${model}|${mode}`,
		});
	}
	return hits;
}

// ------------------------------------------------------- unused approved list

function globMatches(pattern: string, model: string): boolean {
	const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");
	return [model, model.split("/").pop() || model].some((candidate) => re.test(candidate));
}

export type PruneData = { policy: ApprovedModelsPolicy; used: { vendors: string[]; models: string[] } };

export function unusedApprovedHits(data: PruneData): CheckHit[] {
	const m = getMessage();
	const { policy, used } = data;
	// Nothing reported at all says the collectors are quiet, not that the list is stale.
	if (!policy.enabled || (!used.vendors.length && !used.models.length)) return [];
	const vendors = new Set(used.vendors);
	let providers = policy.providers.filter((p) => !vendors.has(p));
	// The list must keep a provider while it is on: never offer to empty it.
	if (providers.length >= policy.providers.length) providers = [];
	const models = policy.models.filter((pattern) => !used.models.some((model) => globMatches(pattern, model)));
	if (!providers.length && !models.length) return [];
	const lines = [...providers.map((p) => m.ANALYST_POLICY_UNUSED_PROVIDER(p)), ...models.map((p) => m.ANALYST_POLICY_UNUSED_MODEL(p))];
	return [
		{
			subjectKey: "approved-list",
			severity: "info",
			confidence: "medium",
			render: () => ({
				title: m.ANALYST_POLICY_UNUSED_TITLE(providers.length + models.length),
				summary: m.ANALYST_POLICY_UNUSED_SUMMARY(lines.map((l) => `- ${l}`).join("\n"), PRUNE_DAYS),
			}),
			counts: [
				{ label: m.ANALYST_CHECK_COUNT_UNUSED_PROVIDERS, value: providers.length },
				{ label: m.ANALYST_CHECK_COUNT_UNUSED_MODELS, value: models.length },
			],
			links: [{ label: m.ANALYST_CHECK_LINK_APPROVED_MODELS, href: COLLECTION_LINKS.approvedModels }],
			suggestion: {
				options: [{ id: "prune", change: { target: "approved_models", addProviders: [], addModels: [], removeProviders: providers, removeModels: models } }],
			},
			fingerprint: [...providers, "|", ...models].sort().join(","),
		},
	];
}

// ------------------------------------------------------- noisy detection rule

/** The alerts a rule's matches would have raised with this cooldown: one per group, then none until the cooldown has passed. */
export function simulateAlerts(matches: Pick<DetectionMatch, "groupKey" | "windowEnd" | "lastAt">[], cooldownMinutes: number): number {
	const at = (match: Pick<DetectionMatch, "windowEnd" | "lastAt">) => Date.parse(match.windowEnd || match.lastAt || "") || 0;
	const last = new Map<string, number>();
	let alerts = 0;
	for (const match of [...matches].sort((a, b) => at(a) - at(b))) {
		const previous = last.get(match.groupKey);
		const when = at(match);
		if (previous !== undefined && when - previous < cooldownMinutes * 60_000) continue;
		last.set(match.groupKey, when);
		alerts += 1;
	}
	return alerts;
}

const significant = (value: number) => Number(value.toPrecision(3));
const median = (values: number[]) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};

export type Proposal = { threshold?: number; cooldownMinutes?: number; after: DetectionMatch[] };

/**
 * The change to offer a rule, and the matches it would have kept. A
 * threshold rule's value moves to the median matched value (the matches a
 * higher bar keeps are exactly those already above it, so no second preview
 * is needed); a baseline's score likewise; any other kind gets a longer
 * cooldown. Null when no change would help.
 */
export function proposeDetectionChange(definition: DetectionDefinition, cooldownMinutes: number, matches: DetectionMatch[]): Proposal | null {
	if (definition.kind === "threshold" && matches.length) {
		const raising = definition.comparator === "gt" || definition.comparator === "gte";
		const mid = significant(median(matches.map((x) => x.value)));
		const next = raising ? Math.max(mid, significant(definition.value * 1.5 || 1)) : Math.min(mid, significant(definition.value / 1.5));
		if (raising ? next <= definition.value : next >= definition.value) return null;
		const keep = matches.filter((x) => (raising ? (definition.comparator === "gt" ? x.value > next : x.value >= next) : definition.comparator === "lt" ? x.value < next : x.value <= next));
		return { threshold: next, after: keep };
	}
	if (definition.kind === "baseline" && matches.length) {
		const scores = matches.map((x) => x.baseline?.score ?? 0);
		const next = Math.min(100, Math.max(significant(median(scores)), Math.round((definition.threshold + 0.5) * 10) / 10));
		if (next <= definition.threshold) return null;
		return { threshold: next, after: matches.filter((x) => (x.baseline?.score ?? 0) >= next) };
	}
	const cooldown = Math.min(LIMITS.maxCooldownMinutes, Math.max(cooldownMinutes * 4, POLICY_THRESHOLDS.minSuggestedCooldown));
	if (cooldown <= cooldownMinutes) return null;
	return { cooldownMinutes: cooldown, after: matches };
}

export const isNoisy = (rule: Pick<DetectionRuleStat, "alerts" | "noise" | "useful">) =>
	(rule.noise >= POLICY_THRESHOLDS.noiseVotes && rule.noise >= rule.useful * POLICY_THRESHOLDS.noiseRatio) || rule.alerts >= POLICY_THRESHOLDS.constantAlerts;

export type DetectionData = { rules: (DetectionRuleStat & { matches: DetectionMatch[] | null })[] };

export function noisyDetectionHits(data: DetectionData): CheckHit[] {
	const m = getMessage();
	const hits: CheckHit[] = [];
	for (const rule of data.rules) {
		if (!isNoisy(rule) || !rule.matches) continue;
		const proposal = proposeDetectionChange(rule.definition, rule.cooldownMinutes, rule.matches);
		if (!proposal) continue;
		const before = simulateAlerts(rule.matches, rule.cooldownMinutes);
		const after = simulateAlerts(proposal.after, proposal.cooldownMinutes ?? rule.cooldownMinutes);
		if (after >= before) continue;
		const backtest = { days: WINDOW_DAYS, before, after };
		const option: SuggestionOption = {
			id: proposal.threshold !== undefined ? "raise_threshold" : "raise_cooldown",
			change: {
				target: "detection_rule",
				ruleId: rule.id,
				...(proposal.threshold !== undefined ? { threshold: proposal.threshold } : {}),
				...(proposal.cooldownMinutes !== undefined ? { cooldownMinutes: proposal.cooldownMinutes } : {}),
			},
			backtest,
		};
		const noisy = rule.noise >= POLICY_THRESHOLDS.noiseVotes;
		hits.push({
			subjectKey: rule.id,
			severity: "warning",
			confidence: noisy ? "high" : "medium",
			render: (p) => ({
				title: m.ANALYST_POLICY_NOISY_TITLE(p.text(rule.name)),
				summary: [
					m.ANALYST_POLICY_NOISY_SUMMARY({ rule: p.text(rule.name), alerts: rule.alerts, noise: rule.noise, useful: rule.useful, days: WINDOW_DAYS }),
					proposal.threshold !== undefined
						? m.ANALYST_POLICY_NOISY_THRESHOLD(proposal.threshold, rule.definition.kind === "baseline" ? rule.definition.threshold : (rule.definition as { value?: number }).value ?? 0)
						: m.ANALYST_POLICY_NOISY_COOLDOWN(proposal.cooldownMinutes ?? rule.cooldownMinutes, rule.cooldownMinutes),
					m.ANALYST_POLICY_BACKTEST(before, after, WINDOW_DAYS),
				].join("\n\n"),
			}),
			counts: [
				{ label: m.ANALYST_CHECK_COUNT_ALERTS, value: rule.alerts },
				{ label: m.ANALYST_CHECK_COUNT_NOISE_VOTES, value: rule.noise },
				{ label: m.ANALYST_CHECK_COUNT_USEFUL_VOTES, value: rule.useful },
				{ label: m.ANALYST_CHECK_COUNT_BACKTEST_BEFORE, value: before },
				{ label: m.ANALYST_CHECK_COUNT_BACKTEST_AFTER, value: after },
			],
			links: [{ label: m.ANALYST_CHECK_LINK_DETECTION, href: detectionHref(rule.id) }],
			assumptions: [m.ANALYST_POLICY_BACKTEST_ASSUMPTION],
			suggestion: { options: [option] },
			fingerprint: `${option.id}|${proposal.threshold ?? ""}|${proposal.cooldownMinutes ?? ""}`,
		});
	}
	return hits;
}

// ------------------------------------------------------------- the registry

const policyLinks = () => [policiesLink()];

export const POLICY_CHECKS: CheckDefinition<any>[] = [
	{
		id: "warnings_sent_anyway",
		kind: "policy",
		severity: "warning",
		windowDays: WINDOW_DAYS,
		links: policyLinks,
		load: (ctx, window) => memoPolicyData(ctx, window),
		evaluate: (data: PolicyData) => sentAnywayHits(data),
	} satisfies CheckDefinition<PolicyData>,
	{
		id: "dormant_warnings",
		kind: "policy",
		severity: "info",
		windowDays: WINDOW_DAYS,
		links: policyLinks,
		load: (ctx, window) => memoPolicyData(ctx, window),
		evaluate: (data: PolicyData) => dormantHits(data),
	} satisfies CheckDefinition<PolicyData>,
	{
		id: "unprotected_channel",
		kind: "policy",
		severity: "warning",
		windowDays: WINDOW_DAYS,
		links: policyLinks,
		load: (ctx, window) => memoPolicyData(ctx, window),
		evaluate: (data: PolicyData) => unprotectedHits(data),
	} satisfies CheckDefinition<PolicyData>,
	{
		id: "unapproved_model_in_daily_use",
		kind: "policy",
		severity: "warning",
		windowDays: WINDOW_DAYS,
		links: () => [{ label: getMessage().ANALYST_CHECK_LINK_POLICIES, href: POLICY_LINKS.aiTools }],
		load: async (ctx, window) => {
			const [policy, effective, models] = await Promise.all([
				memoApprovedPolicy(ctx),
				memoEnforcement(ctx),
				modelUse(ctx.databaseConfigId, window),
			]);
			return { policy, mode: String(effective.settings.approvedModelsMode ?? "off"), models };
		},
		evaluate: (data: ModelData) => unapprovedModelHits(data),
	} satisfies CheckDefinition<ModelData>,
	{
		id: "unused_approved_entries",
		kind: "policy",
		severity: "info",
		windowDays: PRUNE_DAYS,
		links: () => [],
		load: async (ctx, window) => {
			const policy = await memoApprovedPolicy(ctx);
			if (!policy.enabled) return { policy, used: { vendors: [], models: [] } };
			return { policy, used: await usedProvidersAndModels(ctx.databaseConfigId, window) };
		},
		evaluate: (data: PruneData) => unusedApprovedHits(data),
	} satisfies CheckDefinition<PruneData>,
	{
		id: "noisy_detection_rule",
		kind: "policy",
		severity: "warning",
		windowDays: WINDOW_DAYS,
		links: () => [],
		load: async (ctx, window) => {
			const stats = await detectionStats(ctx.databaseConfigId, window);
			// The noisiest first; only these few are backtested, each a 30-day preview.
			const candidates = stats.filter(isNoisy).sort((a, b) => b.noise - a.noise || b.alerts - a.alerts).slice(0, MAX_BACKTESTS);
			const rules: DetectionData["rules"] = [];
			for (const rule of candidates) {
				let matches: DetectionMatch[] | null = null;
				try {
					matches = await backtestMatches(ctx.databaseConfigId, rule.definition, ctx.now);
				} catch {
					matches = null;
				}
				rules.push({ ...rule, matches });
			}
			return { rules };
		},
		evaluate: (data: DetectionData) => noisyDetectionHits(data),
	} satisfies CheckDefinition<DetectionData>,
];
