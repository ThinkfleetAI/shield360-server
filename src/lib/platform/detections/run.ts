import { createHmac } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent, type AlertEventInput } from "@/lib/alerts/emit";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { planAutoRisks } from "@/lib/platform/governance/risk/plan";
import { likelihoodFromCount, type RiskCandidate } from "@/lib/platform/governance/risk/rules";
import type { RiskCategory, RiskStatus } from "@/lib/platform/governance/risk/types";
import { consoleLog } from "@/utils/log";
import { evaluateDefinition, isMissingTable, type DetectionReader, type EventRow } from "./evaluate";
import { storedActions, storedDefinition } from "./parse";
import { readSettings, type PriceRow } from "./query";
import type { SignalDefinition } from "./signals";
import type { DetectionCaseInput } from "@/lib/platform/cases/records";
// SHIELD: agent containment — a rule may pull the kill switch of the gateway agent it matched.
import { containMatch, liveContainDeps, planContainment, reportHeld, type ContainDeps, type ContainOutcome } from "./contain";
import {
	LIMITS,
	PREVIEW_RANGES,
	isPersonal,
	isSeverity,
	signalsOf,
	windowOf,
	type DetectionActions,
	type DetectionDefinition,
	type DetectionMatch,
	type DetectionSeverity,
	type PreviewRange,
	type PreviewResult,
} from "./types";

// SHIELD: the detection scan, and the preview.
//
// Every five minutes the scan takes the enabled rules that are due, at most
// MAX_RULES_PER_RUN and MAX_RULES_PER_TENANT_PER_RUN of them, oldest due
// first, and for each:
//
// 1. claims it: a conditional update of its next run, so of two workers only
//    one evaluates it;
// 2. evaluates it as of now (evaluate.ts);
// 3. for each match, worst first and at most MAX_ALERTS_PER_RULE, skips a
//    group still in its cooldown, else records the match and acts: an alert
//    (dedupe key: rule, group, window), an observed risk, both carrying
//    `investigate` when the rule asks for an AI investigation;
//    SHIELD: and, for a rule that contains, first pulls the kill switch of
//    the gateway agent the match names (contain.ts), the alert saying what
//    was done or why nothing was;
// 4. records the outcome on the rule: when it last matched, how many, or the
//    error. One rule failing never stops the others.
//
// What an alert says in words — its title and body — is the rule, the kind
// of group and counts; never who or what matched. Who matched (a person, a
// machine, a model…) travels only in structured attributes — `subjectType`,
// `subject`, and `groupKey`, a keyed hash stable across runs — so the AI
// analyst can pseudonymise it before anything reaches a model, and nothing
// that renders the title names anyone. A risk keeps only the hash.

export const MAX_RULES_PER_RUN = 200;
export const MAX_RULES_PER_TENANT_PER_RUN = 25;
export const MAX_ALERTS_PER_RULE = 10;
export const MAX_ALERTS_PER_TENANT_PER_RUN = 50;
/** The scan stops starting rules after this long; the rest are due on the next run. */
export const RUN_TIME_BUDGET_MS = 4 * 60_000;
/** Group states not matched for this long are forgotten. */
export const GROUP_STATE_RETENTION_DAYS = 30;

const MAX_ERROR = 300;

// ------------------------------------------------------------- live reader

function asError(err: unknown): Error {
	return new Error(typeof err === "string" ? err : err instanceof Error ? err.message : "ClickHouse query failed");
}

const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const attr = (attributes: unknown, ...keys: string[]) => {
	const a = (attributes && typeof attributes === "object" ? attributes : {}) as Record<string, unknown>;
	for (const k of keys) if (text(a[k])) return text(a[k]);
	return "";
};

async function readAlertEvents(tenantId: string, start: Date, end: Date): Promise<EventRow[]> {
	const rows = await prisma.alertEvent.findMany({
		// Never its own alerts: a rule over alerts would otherwise feed on what it raised.
		where: { databaseConfigId: tenantId, firedAt: { gte: start, lt: end }, kind: { not: DETECTION_ALERT_KIND } },
		select: { kind: true, severity: true, status: true, firedAt: true, attributes: true },
		orderBy: { firedAt: "asc" },
		take: LIMITS.maxEventRows,
	});
	return rows.map((r) => ({
		at: r.firedAt.getTime(),
		fields: { kind: r.kind, severity: r.severity, status: r.status },
		dims: {
			person: attr(r.attributes, "userName", "user"),
			machine: attr(r.attributes, "hostName", "host", "machine"),
			agent: attr(r.attributes, "client", "agent"),
			tool: attr(r.attributes, "tool"),
			model: attr(r.attributes, "model"),
		},
	}));
}

async function readAuditEvents(tenantId: string, start: Date, end: Date): Promise<EventRow[]> {
	const rows = await prisma.auditEvent.findMany({
		where: { databaseConfigId: tenantId, createdAt: { gte: start, lt: end } },
		select: { action: true, category: true, outcome: true, targetType: true, actorEmail: true, actorId: true, createdAt: true },
		orderBy: { createdAt: "asc" },
		take: LIMITS.maxEventRows,
	});
	return rows.map((r) => ({
		at: r.createdAt.getTime(),
		fields: { action: r.action, category: r.category, outcome: r.outcome, target_type: r.targetType || "" },
		dims: { person: r.actorEmail || r.actorId || "" },
	}));
}

async function readInventory(tenantId: string, start: Date, end: Date): Promise<EventRow[]> {
	const { getInventory } = await import("@/lib/platform/governance/inventory");
	const report = await getInventory(tenantId, end);
	const out: EventRow[] = [];
	for (const asset of report.assets) {
		const at = asset.firstSeen ? Date.parse(asset.firstSeen) : NaN;
		if (!Number.isFinite(at) || at < start.getTime() || at >= end.getTime()) continue;
		out.push({
			at,
			fields: { type: asset.type, vendor: asset.vendor, status: asset.status, approval: asset.approval, active: asset.active },
			dims: {
				asset: `${asset.type}:${asset.name}`,
				vendor: asset.vendor,
				...(asset.type === "model" ? { model: asset.name } : {}),
				...(asset.type === "tool" ? { tool: asset.name } : {}),
			},
		});
		if (out.length >= LIMITS.maxEventRows) break;
	}
	return out;
}

/**
 * SHIELD: detections from logs — what changed in each app: the behavior
 * engine's own change sources (flag and configuration changes, behavior/live.ts)
 * and deploys from its release series. Only changes that name an app are
 * events of it; labels, flag keys and who made the change are not kept.
 */
/**
 * The release series: no table yet (the behavior engine has not run for this
 * environment) is no deploys; any other failure fails the read, so the rule
 * records an error instead of an evaluation that silently missed deploys.
 */
async function readReleases(tenantId: string, query: string, params: Record<string, unknown>): Promise<Record<string, unknown>[]> {
	const { data, err } = await connectorDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw asError(err);
	}
	return (data || []) as Record<string, unknown>[];
}

export async function readAppChanges(tenantId: string, start: Date, end: Date): Promise<EventRow[]> {
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { projectId: true, project: { select: { organisationId: true } } } });
	const organisationId = config?.project?.organisationId;
	if (!config?.projectId || !organisationId) return [];
	const [{ changes }, { releasesQuery }, { deploysFrom }] = await Promise.all([import("@/lib/behavior/live"), import("@/lib/behavior/sql"), import("@/lib/behavior/correlate")]);
	const tenant = { id: tenantId, projectId: config.projectId, organisationId };
	const releases = releasesQuery(end.getTime());
	const [changed, released] = await Promise.all([
		changes(tenant, start, end),
		readReleases(tenantId, releases.sql, releases.params),
	]);
	const deploys = deploysFrom(
		released.map((r) => ({ entity: text(r.entity), release: text(r.release), firstAt: Number(r.first) * 1000 })),
		start.getTime()
	);
	return [...changed, ...deploys]
		.filter((c) => c.entity && Number.isFinite(c.at) && c.at >= start.getTime() && c.at < end.getTime())
		.sort((a, b) => a.at - b.at)
		.slice(0, LIMITS.maxEventRows)
		.map((c) => ({ at: c.at, fields: { kind: c.kind }, dims: { app: c.entity as string } }));
}

export const liveReader: DetectionReader = {
	async query(sql, signal, tenantId) {
		if (signal.tenancy === "column") {
			// The same refusal readCollector makes: a shared table is never read without its tenant.
			if (!sql.includes(tenantPredicate(tenantId))) throw new Error("A detection query was about to run without its tenant filter.");
			const { data, err } = await intelligenceDataCollector({ query: sql }, "query", tenantId);
			if (err) throw asError(err);
			return (data || []) as Record<string, unknown>[];
		}
		if (signal.tenancy !== "database") throw new Error("A detection query was built for a signal that is not read from ClickHouse.");
		// Traces live in the tenant's own database: this connection holds nobody else's.
		// SHIELD: detections from logs — a large table's read is bounded on the server too.
		const { data, err } = await connectorDataCollector({ query: sql, ...(signal.readLimits ? { clickhouse_settings: readSettings(signal.readLimits) } : {}) }, "query", tenantId);
		if (err) throw asError(err);
		return (data || []) as Record<string, unknown>[];
	},
	async events(signal: SignalDefinition, tenantId, start, end) {
		if (signal.key === "alert_events") return readAlertEvents(tenantId, start, end);
		if (signal.key === "audit_events") return readAuditEvents(tenantId, start, end);
		if (signal.key === "inventory_assets") return readInventory(tenantId, start, end);
		if (signal.key === "app_changes") return readAppChanges(tenantId, start, end);
		throw new Error("A detection read events of a signal that has none.");
	},
	async prices(tenantId, models): Promise<PriceRow[]> {
		const { loadModelPrices, matchModelPrice } = await import("@/lib/platform/collector/pricing");
		const prices = await loadModelPrices(tenantId);
		const out: PriceRow[] = [];
		for (const model of models) {
			const match = matchModelPrice(model, prices);
			if (match.price) out.push({ model, input: match.price.input, output: match.price.output, cacheRead: match.price.cacheRead, cacheWrite: match.price.cacheWrite });
		}
		return out;
	},
};

// ------------------------------------------------------------------ preview

/** What the rule would have matched in the range: evaluated, never acted on. */
export async function previewDefinition(tenantId: string, definition: DetectionDefinition, range: PreviewRange, now = new Date(), reader: DetectionReader = liveReader): Promise<PreviewResult> {
	const minutes = PREVIEW_RANGES[range];
	const result = await evaluateDefinition(definition, tenantId, { end: now, rangeMinutes: minutes }, reader);
	return {
		range,
		start: new Date(now.getTime() - minutes * 60_000).toISOString(),
		end: now.toISOString(),
		matches: result.matches,
		truncated: result.truncated,
		unavailable: result.unavailable,
	};
}

// ------------------------------------------------------------------ actions

export const DETECTION_ALERT_KIND = "detection.match";

/** A keyed hash of a group within one rule: stable across runs, meaningless outside it. */
export function groupHash(ruleId: string, groupKey: string): string {
	const secret = process.env.NEXTAUTH_SECRET || process.env.CRON_JOB_SECRET || "shield360-detections";
	return createHmac("sha256", secret).update(`${ruleId}\u0001${groupKey}`).digest("hex").slice(0, 24);
}

/** The alert's window segment: matches of one group in one window are one alert. */
export function windowBucket(match: DetectionMatch, windowMinutes: number): number {
	const end = Date.parse(match.windowEnd);
	return Math.floor((Number.isFinite(end) ? end : 0) / Math.max(1, windowMinutes * 60_000));
}

export type RunRule = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	name: string;
	kind: string;
	severity: string;
	definition: unknown;
	actions: unknown;
	cooldownMinutes: number;
	scheduleMinutes: number;
	version: number;
	nextRunAt: Date | null;
	/** SHIELD: security cases — the template it was made from, for the case it opens. */
	templateKey?: string | null;
	/** SHIELD: agent containment — whose authority a containing rule acts with (contain.ts). */
	createdByUserId?: string | null;
	updatedByUserId?: string | null;
};

/** Attributes for an alert or a risk's facts: counts and dimensions, and a hash where it would name someone. */
export function matchAttributes(rule: Pick<RunRule, "id" | "version">, definition: DetectionDefinition, match: DetectionMatch, actions: DetectionActions, hash: string, containment?: ContainOutcome | null) {
	const attributes: Record<string, string | number | boolean> = {
		ruleId: rule.id,
		ruleVersion: rule.version,
		detectionKind: definition.kind,
		signal: signalsOf(definition).join(","),
		value: match.value,
		count: match.count,
		windowMinutes: windowOf(definition),
		groupKey: hash,
	};
	if (match.threshold !== undefined) attributes.threshold = match.threshold;
	if (match.baseline) {
		attributes.baselineMean = match.baseline.mean;
		attributes.score = match.baseline.score;
	}
	// The subject: who or what the match is about (the group, or for a first
	// sighting per group, the group rather than the new value). Further parts
	// (the new value itself) are named by their dimension.
	const [subject, ...rest] = match.parts;
	if (subject) {
		attributes.subjectType = subject.dimension;
		attributes.subject = subject.value;
	}
	for (const part of rest) attributes[part.dimension] = part.value;
	if (actions.investigate) attributes.investigate = true;
	// SHIELD: agent containment — what was done to the agent, or why nothing was.
	if (containment) {
		attributes.containment = containment.status;
		if (containment.reason) attributes.containmentReason = containment.reason;
	}
	return attributes;
}

/** The alert's title: the rule and the kind of group, never its value. */
export function alertTitle(ruleName: string, match: DetectionMatch): string {
	const m = getMessage();
	const subject = match.parts[0];
	const of = subject ? (m.DETECTION_DIMENSION_LABELS[subject.dimension] || subject.dimension).toLowerCase() : "";
	return m.DETECTION_ALERT_TITLE(ruleName.slice(0, 150), of, match.count);
}

function summary(definition: DetectionDefinition, match: DetectionMatch): string {
	const m = getMessage();
	const what = m.DETECTION_SIGNAL_LABELS[signalsOf(definition)[0]] || signalsOf(definition)[0];
	switch (definition.kind) {
		case "threshold":
			return m.DETECTION_SUMMARY_THRESHOLD(what, match.value, m.DETECTION_COMPARATOR_LABELS[definition.comparator], definition.value, definition.windowMinutes);
		case "baseline":
			return m.DETECTION_SUMMARY_BASELINE(what, match.value, match.baseline?.mean ?? 0, match.baseline?.score ?? 0, definition.windowMinutes);
		case "sequence":
			return m.DETECTION_SUMMARY_SEQUENCE(m.DETECTION_SIGNAL_LABELS[definition.first.signal] || definition.first.signal, m.DETECTION_SIGNAL_LABELS[definition.then.signal] || definition.then.signal, match.value, definition.withinMinutes);
		case "first_seen":
			return m.DETECTION_SUMMARY_FIRST_SEEN(what, m.DETECTION_DIMENSION_LABELS[definition.field] || definition.field, definition.lookbackDays);
		case "absence":
			return m.DETECTION_SUMMARY_ABSENCE(what, definition.silentMinutes);
	}
}

const IMPACT: Record<DetectionSeverity, number> = { info: 2, warning: 3, critical: 4 };

export function riskCandidate(rule: RunRule, definition: DetectionDefinition, match: DetectionMatch, actions: DetectionActions, hash: string, now: Date): RiskCandidate {
	const m = getMessage();
	const severity: DetectionSeverity = isSeverity(rule.severity) ? rule.severity : "warning";
	const facts: Record<string, string | number> = { rule: rule.name.slice(0, 120), kind: m.DETECTION_KIND_LABELS[definition.kind] || definition.kind };
	for (const part of match.parts) facts[m.DETECTION_DIMENSION_LABELS[part.dimension] || part.dimension] = isPersonal(part.dimension) ? hash : part.value;
	return {
		autoKey: `detection:${rule.id}:${hash}`,
		source: "detection",
		title: rule.name.slice(0, 200),
		description: m.DETECTION_RISK_DESCRIPTION(summary(definition, match)),
		category: actions.risk.category as RiskCategory,
		likelihood: likelihoodFromCount(match.count, match.lastAt, now),
		impact: IMPACT[severity],
		assetKeys: [],
		evidence: {
			count: match.count,
			unit: "events",
			first: match.firstAt,
			last: match.lastAt,
			windowDays: Math.max(1, Math.round(windowOf(definition) / 1440)),
			link: detectionHref(rule.id),
			facts,
		},
		evidenceLastAt: match.lastAt ? new Date(match.lastAt) : now,
	};
}

export const detectionHref = (ruleId: string) => `/rule-engine/detections/${encodeURIComponent(ruleId)}`;

/** Opens, refreshes or reopens the observed risk for a match, as the risk scan does for its own. */
export async function upsertDetectionRisk(databaseConfigId: string, candidate: RiskCandidate): Promise<void> {
	const existing = await prisma.aiRisk.findMany({
		where: { databaseConfigId, autoKey: candidate.autoKey },
		select: { id: true, autoKey: true, status: true, closedAt: true, acceptanceExpiresAt: true },
	});
	const plan = planAutoRisks(existing.map((r) => ({ ...r, status: r.status as RiskStatus })), [candidate]);
	const evidence = { evidence: candidate.evidence as object, evidenceLastAt: candidate.evidenceLastAt, likelihood: candidate.likelihood };
	if (plan.create.length) {
		await prisma.aiRisk.createMany({
			data: [{ databaseConfigId, title: candidate.title, description: candidate.description, category: candidate.category, impact: candidate.impact, status: "open", assetKeys: [], source: candidate.source, autoKey: candidate.autoKey, ...evidence }],
			skipDuplicates: true,
		});
	}
	for (const { id } of plan.refresh) await prisma.aiRisk.updateMany({ where: { id, databaseConfigId, status: { in: ["open", "treating"] } }, data: evidence });
	for (const { id } of plan.reopen) await prisma.aiRisk.updateMany({ where: { id, databaseConfigId, status: "closed" }, data: { ...evidence, status: "open", closedAt: null } });
}

export type DetectionRunDeps = {
	reader: DetectionReader;
	emit: (input: AlertEventInput) => Promise<unknown>;
	risk: (databaseConfigId: string, candidate: RiskCandidate) => Promise<void>;
	/** For the time budget; tests pass a fake clock. */
	clock: () => number;
	/** SHIELD: security cases — opens or adds to a case, for rules whose actions ask for one. */
	openCase?: (input: DetectionCaseInput) => Promise<unknown>;
	/** SHIELD: agent containment — resolves, checks and kills, for rules whose actions contain. */
	contain?: ContainDeps;
	/** SHIELD: feature flags — automations that change a flag when this rule fires. Never throws. */
	flags?: (rule: RunRule, now: Date) => Promise<void>;
};

/** SHIELD: feature flags — loaded when a rule fires, so the scan does not pull in the flag store otherwise. */
async function flagsLive(rule: RunRule, now: Date): Promise<void> {
	try {
		const { onDetectionFired } = await import("@/lib/platform/flags/automations");
		await onDetectionFired(rule, now);
	} catch {
		// Automations never stop the scan.
	}
}

/** SHIELD: security cases — loaded when a rule opens a case, so the scan does not pull in the case store otherwise. */
async function openCaseLive(input: DetectionCaseInput): Promise<unknown> {
	const { openCaseForDetection } = await import("@/lib/platform/cases/records");
	return openCaseForDetection(input);
}

export const liveRunDeps: DetectionRunDeps = { reader: liveReader, emit: emitAlertEvent, risk: upsertDetectionRisk, clock: () => Date.now(), openCase: openCaseLive, contain: liveContainDeps, flags: flagsLive };

export type RuleOutcome = { ruleId: string; matches: number; fired: number; suppressed: number; unavailable: string[]; error?: string; contained?: number };

/** An error as it may be stored on the rule and shown: its first line, quoted values elided, clipped. */
export function storableError(err: unknown): string {
	if (isMissingTable(err)) return getMessage().DETECTION_ERROR_UNAVAILABLE;
	const raw = err instanceof Error ? err.message : String(err);
	return (raw.split("\n")[0] || "error").replace(/'[^']*'/g, "'…'").slice(0, MAX_ERROR);
}

/** Evaluates and acts on one claimed rule. Throws when it cannot be evaluated; the caller records that. */
export async function runRule(rule: RunRule, now: Date, deps: DetectionRunDeps, budget: { alerts: number }): Promise<RuleOutcome> {
	const m = getMessage();
	const definition = storedDefinition(rule.definition);
	if (!definition) throw new Error(m.DETECTION_ERROR_INVALID_STORED);
	const actions = storedActions(rule.actions);
	const evaluation = await evaluateDefinition(definition, rule.databaseConfigId, { end: now }, deps.reader);
	const matches = evaluation.matches;
	if (!matches.length) return { ruleId: rule.id, matches: 0, fired: 0, suppressed: 0, unavailable: evaluation.unavailable };

	const hashes = new Map(matches.map((match) => [match.groupKey, groupHash(rule.id, match.groupKey)]));
	const states = await prisma.detectionGroupState.findMany({
		where: { ruleId: rule.id, groupKey: { in: Array.from(hashes.values()) } },
		select: { groupKey: true, lastMatchAt: true },
	});
	const lastMatch = new Map(states.map((s) => [s.groupKey, s.lastMatchAt.getTime()]));
	const cooldownMs = rule.cooldownMinutes * 60_000;
	const severity: DetectionSeverity = isSeverity(rule.severity) ? rule.severity : "warning";
	let fired = 0;
	let suppressed = 0;

	// SHIELD: agent containment — planned over every match not in its cooldown
	// before anything is done, so a run that would kill more agents than one
	// run may kills none of them (contain.ts).
	const cooling = (hash: string) => {
		const last = lastMatch.get(hash);
		return last !== undefined && now.getTime() - last < cooldownMs;
	};
	const due = actions.contain ? matches.filter((match) => !cooling(hashes.get(match.groupKey) as string)) : [];
	const plan = actions.contain ? await planContainment(rule, definition, due, deps.contain) : null;
	if (plan?.held && due[0]) await reportHeld(rule, plan, deps.contain, deps.emit, now, windowBucket(due[0], windowOf(definition)));
	const killed = new Set<string>();

	for (const match of matches) {
		const hash = hashes.get(match.groupKey) as string;
		if (cooling(hash)) {
			suppressed += 1;
			continue;
		}
		if (fired >= MAX_ALERTS_PER_RULE || budget.alerts >= MAX_ALERTS_PER_TENANT_PER_RUN) {
			suppressed += 1;
			continue;
		}
		await prisma.detectionGroupState.upsert({
			where: { ruleId_groupKey: { ruleId: rule.id, groupKey: hash } },
			create: { ruleId: rule.id, groupKey: hash, lastMatchAt: now, lastValue: match.value, matches: 1 },
			update: { lastMatchAt: now, lastValue: match.value, matches: { increment: 1 } },
		});
		lastMatch.set(hash, now.getTime());
		// SHIELD: agent containment — before the alert, so the alert says what was done.
		const containment = plan ? await containMatch(rule, plan, match, deps.contain, killed) : null;
		if (actions.alert || containment) {
			await deps.emit({
				organisationId: rule.organisationId,
				projectId: rule.projectId,
				databaseConfigId: rule.databaseConfigId,
				kind: DETECTION_ALERT_KIND,
				severity,
				title: alertTitle(rule.name, match),
				body: summary(definition, match),
				link: detectionHref(rule.id),
				dedupeKey: `detection:${rule.id}:${hash}:${windowBucket(match, windowOf(definition))}`,
				occurredAt: match.lastAt ? new Date(match.lastAt) : now,
				attributes: matchAttributes(rule, definition, match, actions, hash, containment),
			});
		}
		if (actions.risk.enabled) await deps.risk(rule.databaseConfigId, riskCandidate(rule, definition, match, actions, hash, now));
		// SHIELD: security cases — one case per rule and subject while it is open; a failure never stops the scan.
		if (actions.case && deps.openCase) {
			const subject = match.parts[0];
			const type = subject?.dimension === "person" ? "person" : subject?.dimension === "machine" ? "machine" : null;
			await deps
				.openCase({
					tenantId: rule.databaseConfigId,
					ruleId: rule.id,
					ruleName: rule.name,
					templateKey: rule.templateKey ?? null,
					severity,
					groupHash: hash,
					subject: type && subject ? { type, value: subject.value } : null,
					count: match.count,
					occurredAt: match.lastAt ? new Date(match.lastAt) : now,
					windowEnd: match.windowEnd,
				})
				.catch((err: unknown) => consoleLog(`Detection rule ${rule.id} could not open a case: ${err instanceof Error ? err.name : "error"}`));
		}
		fired += 1;
		budget.alerts += 1;
	}
	// SHIELD: feature flags — automatic flips when this rule raised something this run.
	if (fired && deps.flags) await deps.flags(rule, now).catch(() => undefined);
	return { ruleId: rule.id, matches: matches.length, fired, suppressed, unavailable: evaluation.unavailable, ...(actions.contain ? { contained: killed.size } : {}) };
}

const RUN_SELECT = {
	id: true,
	organisationId: true,
	projectId: true,
	databaseConfigId: true,
	name: true,
	kind: true,
	severity: true,
	definition: true,
	actions: true,
	cooldownMinutes: true,
	scheduleMinutes: true,
	version: true,
	nextRunAt: true,
	templateKey: true,
	createdByUserId: true,
	updatedByUserId: true,
} as const;

/** The due rules this run takes: oldest due first, capped per tenant and in all. */
export function pickDue<T extends { databaseConfigId: string }>(due: T[], perTenant = MAX_RULES_PER_TENANT_PER_RUN, total = MAX_RULES_PER_RUN): T[] {
	const taken = new Map<string, number>();
	const out: T[] = [];
	for (const rule of due) {
		const n = taken.get(rule.databaseConfigId) ?? 0;
		if (n >= perTenant) continue;
		taken.set(rule.databaseConfigId, n + 1);
		out.push(rule);
		if (out.length >= total) break;
	}
	return out;
}

export type ScanResult = { due: number; evaluated: number; matched: number; alerts: number; suppressed: number; failed: number; skipped: number; results: RuleOutcome[] };

export async function runDetectionScan(now = new Date(), deps: DetectionRunDeps = liveRunDeps): Promise<ScanResult> {
	const started = deps.clock();
	const due = (await prisma.detectionRule.findMany({
		where: { enabled: true, OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }] },
		orderBy: [{ nextRunAt: "asc" }, { id: "asc" }],
		take: MAX_RULES_PER_RUN * 4,
		select: RUN_SELECT,
	})) as RunRule[];
	const picked = pickDue(due);
	const budgets = new Map<string, { alerts: number }>();
	const results: RuleOutcome[] = [];
	let skipped = due.length - picked.length;
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const securityGate = moduleJobGate("security");

	for (const rule of picked) {
		if (deps.clock() - started >= RUN_TIME_BUDGET_MS) {
			skipped += 1;
			continue;
		}
		const next = new Date(now.getTime() + rule.scheduleMinutes * 60_000);
		const { count } = await prisma.detectionRule.updateMany({
			where: { id: rule.id, enabled: true, version: rule.version, nextRunAt: rule.nextRunAt },
			data: { nextRunAt: next, lastRunAt: now },
		});
		// Another worker took it, or it changed since it was read.
		if (count !== 1) continue;
		// SHIELD: product modules — detections are Security's; the schedule moves on, the rule does not run.
		if (!(await securityGate.allows(rule.organisationId))) {
			skipped += 1;
			continue;
		}
		const budget = budgets.get(rule.databaseConfigId) ?? { alerts: 0 };
		budgets.set(rule.databaseConfigId, budget);
		try {
			const outcome = await runRule(rule, now, deps, budget);
			results.push(outcome);
			await prisma.detectionRule.updateMany({
				where: { id: rule.id },
				data: {
					lastMatchCount: outcome.matches,
					...(outcome.matches ? { lastMatchAt: now } : {}),
					lastError: null,
					lastErrorAt: null,
					consecutiveErrors: 0,
				},
			});
		} catch (err) {
			const error = storableError(err);
			consoleLog(`Detection rule ${rule.id} failed: ${err instanceof Error ? err.name : "error"}`);
			results.push({ ruleId: rule.id, matches: 0, fired: 0, suppressed: 0, unavailable: [], error });
			await prisma.detectionRule
				.updateMany({ where: { id: rule.id }, data: { lastError: error, lastErrorAt: now, consecutiveErrors: { increment: 1 } } })
				.catch(() => undefined);
		}
	}

	await prisma.detectionGroupState
		.deleteMany({ where: { lastMatchAt: { lt: new Date(now.getTime() - GROUP_STATE_RETENTION_DAYS * 86_400_000) } } })
		.catch(() => undefined);

	const sum = (pick: (r: RuleOutcome) => number) => results.reduce((t, r) => t + pick(r), 0);
	return {
		due: due.length,
		evaluated: results.length,
		matched: sum((r) => r.matches),
		alerts: sum((r) => r.fired),
		suppressed: sum((r) => r.suppressed),
		failed: results.filter((r) => r.error).length,
		skipped,
		results,
	};
}
