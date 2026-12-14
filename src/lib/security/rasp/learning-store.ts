import type { Prisma } from "@prisma/client";
import { effectiveRaspSettings, getRaspDefaults } from "@/lib/security/rasp/defaults";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { num, type Window } from "@/lib/platform/collector/queries";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { listCustomRules } from "./custom-rules-store";
import {
	DEFAULT_LEARNING_THRESHOLDS,
	generateSuggestions,
	learnedRule,
	LEARNING_FLAG_LIMIT,
	LEARNING_QUERY_LIMIT,
	learningEventsQuery,
	learningFlagsQuery,
	learningHostsQuery,
	learningRoutesQuery,
	learningVulnsQuery,
	learningWindow,
	reconcileSuggestions,
	storedEvidence,
	storedProposal,
	storedThresholds,
	type AttackPresence,
	type EventGroup,
	type HostTraffic,
	type LearnedSuggestion,
	type LearningContext,
	type LearningKind,
	type LearningObservations,
	type LearningSuggestionView,
	type LearningThresholds,
	type RouteTraffic,
	type VulnGroup,
} from "./learning";
import { isActiveDecision, parseQueueKey, queueKeyString, type DecisionRefusal, type QueueChange, type RaspQueueDecisionView } from "./queue";
import { decideCustomRule, decideQueueItem } from "./queue-store";
import { settingsOfRow } from "./settings";
import { isRaspAttackType, type RaspSettings } from "./types";
import type { RaspCustomRule } from "./custom-rules";

// SHIELD: RASP learning mode — reads what an environment's apps reported,
// runs the learning (learning.ts) and keeps the suggestions. Every read and
// write is one environment (a database config of the current project,
// resolved by the route or iterated by the scheduled job), never one named by
// a request. Accepting hands the suggestion to the decision queue's own
// paths (queue-store.ts), so the change is signed, audited and undoable
// exactly like a reviewer's decision.

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const strings = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const MAX_SUGGESTIONS_READ = 200;
const MAX_DECISIONS_READ = 1000;

/** ClickHouse's time text ("2026-10-29 12:00:00", UTC) as ISO. */
const isoOf = (text: string): string => {
	if (!text) return "";
	const d = new Date(`${text.replace(" ", "T")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(d.getTime()) ? "" : d.toISOString();
};

// ---- Thresholds ---------------------------------------------------------------

export async function getLearningSettings(databaseConfigId: string): Promise<{ thresholds: LearningThresholds; lastRunAt: string | null }> {
	const row = await prisma.raspLearningSettings.findUnique({ where: { databaseConfigId } });
	return { thresholds: storedThresholds(row), lastRunAt: row?.lastRunAt ? row.lastRunAt.toISOString() : null };
}

export async function saveLearningSettings(databaseConfigId: string, thresholds: LearningThresholds, userId: string | null): Promise<{ before: LearningThresholds; after: LearningThresholds }> {
	const { thresholds: before } = await getLearningSettings(databaseConfigId);
	const data = { ...thresholds, updatedByUserId: userId };
	const row = await prisma.raspLearningSettings.upsert({ where: { databaseConfigId }, create: { databaseConfigId, ...data }, update: data });
	return { before, after: storedThresholds(row) };
}

// ---- Observation ----------------------------------------------------------------

async function collectorRows(databaseConfigId: string, query: string): Promise<{ rows: Row[]; unavailable: boolean }> {
	if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return { rows: [], unavailable: true };
		throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	}
	return { rows: (data || []) as Row[], unavailable: false };
}

/**
 * Spans are a help, not a requirement: a failed read leaves them out of this
 * run (null), and so does every suggestion that would rest on them.
 */
async function spanRows(databaseConfigId: string, build: (table: string) => string, window: Window, apps: string[]): Promise<Row[] | null> {
	if (!apps.length) return [];
	try {
		const scope = await traceReadScope(databaseConfigId);
		const { data, err } = await queryScopedTracesSql(build(scope.table), scope, databaseConfigId, {
			query_params: { start: window.start.toISOString(), end: window.end.toISOString(), apps },
		});
		if (err) {
			consoleLog("RASP learning: span read failed; learning without spans this run.");
			return null;
		}
		return Array.isArray(data) ? (data as Row[]) : [];
	} catch {
		consoleLog("RASP learning: span read failed; learning without spans this run.");
		return null;
	}
}

/** What the environment's apps reported over the window, as the learning reads it. Never an input value. */
export async function readObservations(databaseConfigId: string, window: Window): Promise<{ observations: LearningObservations; unavailable: boolean }> {
	const ev = await collectorRows(databaseConfigId, learningEventsQuery(databaseConfigId, window));
	// The safety reads fail closed: an error is "could not tell", never "nothing there".
	// A missing table is the one honest empty (IAST or RASP never stored here).
	const fl = await collectorRows(databaseConfigId, learningFlagsQuery(databaseConfigId, window)).catch(() => null);
	const vu = await collectorRows(databaseConfigId, learningVulnsQuery(databaseConfigId, window)).catch(() => null);
	const events: EventGroup[] = [];
	for (const r of ev.rows.slice(0, LEARNING_QUERY_LIMIT)) {
		const attack = str(r.attack);
		if (!isRaspAttackType(attack)) continue;
		events.push({
			app: str(r.app),
			attack,
			rule: str(r.rule),
			route: str(r.route),
			events: num(r.events),
			blocked: num(r.blocked),
			days: num(r.days),
			monitoredDays: num(r.monitored_days),
			monitoredLastSeen: num(r.blocked) >= num(r.events) ? "" : isoOf(str(r.monitored_last_seen)),
			firstSeen: isoOf(str(r.first_seen)),
			lastSeen: isoOf(str(r.last_seen)),
			methods: strings(r.methods),
			sinks: strings(r.sinks),
			targets: strings(r.targets),
		});
	}
	const flags: AttackPresence[] = [];
	for (const r of (fl?.rows || []).slice(0, LEARNING_FLAG_LIMIT)) {
		const attack = str(r.attack);
		if (isRaspAttackType(attack)) flags.push({ app: str(r.app), route: str(r.route), attack, rule: str(r.rule) });
	}
	const vulns: VulnGroup[] = (vu?.rows || []).slice(0, LEARNING_FLAG_LIMIT).map((r) => ({ app: str(r.app), route: str(r.route), rule: str(r.rule), sink: str(r.sink), count: num(r.count) }));
	const apps = Array.from(new Set([...events.map((e) => e.app), ...vulns.map((v) => v.app)].filter(Boolean))).sort();
	const outboundApps = Array.from(new Set(events.filter((e) => e.rule === "outbound.not_allowed").map((e) => e.app))).sort();
	const routeRows = await spanRows(databaseConfigId, learningRoutesQuery, window, apps);
	const routes: RouteTraffic[] = (routeRows || []).slice(0, LEARNING_QUERY_LIMIT).map((r) => ({
		app: str(r.app),
		route: str(r.route),
		method: str(r.method),
		requests: num(r.requests),
		days: num(r.days),
	}));
	const hosts: HostTraffic[] = ((await spanRows(databaseConfigId, learningHostsQuery, window, outboundApps)) || []).map((r) => ({
		app: str(r.app),
		host: str(r.host),
		calls: num(r.calls),
		days: num(r.days),
	}));
	const complete = {
		events: ev.rows.length <= LEARNING_QUERY_LIMIT,
		flags: !!fl && fl.rows.length <= LEARNING_FLAG_LIMIT,
		vulns: !!vu && vu.rows.length <= LEARNING_FLAG_LIMIT,
		routes: !!routeRows && routeRows.length <= LEARNING_QUERY_LIMIT,
	};
	if (!complete.flags || !complete.vulns || !complete.routes) consoleLog("RASP learning: a safety read was truncated or failed; allow and rule suggestions are held back this run.");
	return { observations: { events, flags, vulns, routes, hosts, complete }, unavailable: ev.unavailable };
}

type DecisionRow = { id: string; app: string; attack: string; rule: string; route: string; action: string; undoneAt: Date | null; snoozeUntil: Date | null; createdAt: Date };

async function learningContext(databaseConfigId: string, window: Window, now: Date): Promise<{ ctx: LearningContext; activeDecisionIds: Set<string> }> {
	const [settingRows, envDefaults] = await Promise.all([prisma.raspSetting.findMany({ where: { databaseConfigId } }), getRaspDefaults(databaseConfigId)]);
	// SHIELD: RASP environment defaults — suggestions judge what each app actually runs.
	const settings = new Map<string, RaspSettings>(settingRows.map((row) => [row.app, effectiveRaspSettings(settingsOfRow(row), envDefaults.defaults)]));
	const open = (await prisma.raspQueueDecision.findMany({ where: { databaseConfigId, undoneAt: null }, orderBy: { createdAt: "desc" }, take: MAX_DECISIONS_READ })) as DecisionRow[];
	const active = open.filter((d) => isActiveDecision(d, now));
	// A false positive judged in the window counts even if it was undone later. Distinct pairs, no
	// row limit: the veto against blocking must never fall off the end of a page.
	const fps = (await prisma.raspQueueDecision.findMany({
		where: { databaseConfigId, action: { in: ["allow", "dismiss"] }, createdAt: { gte: window.start } },
		select: { app: true, attack: true },
		distinct: ["app", "attack"],
	})) as { app: string; attack: string }[];
	const { rules } = await listCustomRules(databaseConfigId);
	return {
		ctx: { settings, defaults: envDefaults.defaults, activeKeys: new Set(active.map((d) => queueKeyString(d))), falsePositives: fps, customRules: rules as RaspCustomRule[] },
		activeDecisionIds: new Set(active.map((d) => d.id)),
	};
}

// ---- Runs -----------------------------------------------------------------------

export type LearningRunResult = { databaseConfigId: string; skipped?: "disabled"; suggested: number; created: number; refreshed: number; reopened: number; removed: number; unavailable: boolean };

type SuggestionRow = {
	id: string;
	fingerprint: string;
	kind: string;
	app: string;
	attack: string;
	rule: string;
	route: string;
	proposal: unknown;
	evidence: unknown;
	status: string;
	decisionId: string | null;
	decisionEvidence: unknown;
	createdAt: Date;
	updatedAt: Date;
};

const suggestionData = (s: LearnedSuggestion) => ({
	kind: s.kind,
	app: s.app,
	attack: s.attack,
	rule: s.rule,
	route: s.route,
	proposal: s.proposal as unknown as Prisma.InputJsonValue,
	evidence: s.evidence as unknown as Prisma.InputJsonValue,
});

/** One learning run for one environment: observe, suggest, and reconcile with what is stored. */
export async function runLearning(databaseConfigId: string, now = new Date()): Promise<LearningRunResult> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("A learning run was asked for without a valid environment.");
	const { thresholds } = await getLearningSettings(databaseConfigId);
	const empty = { databaseConfigId, suggested: 0, created: 0, refreshed: 0, reopened: 0, removed: 0, unavailable: false };
	if (!thresholds.enabled) return { ...empty, skipped: "disabled" };
	const window = learningWindow(thresholds, now);
	const { observations, unavailable } = await readObservations(databaseConfigId, window);
	const { ctx, activeDecisionIds } = await learningContext(databaseConfigId, window, now);
	const generated = generateSuggestions(observations, ctx, thresholds, now);

	const stored = (await prisma.raspLearningSuggestion.findMany({ where: { databaseConfigId } })) as SuggestionRow[];
	const plan = reconcileSuggestions(
		stored.map((r) => ({
			id: r.id,
			fingerprint: r.fingerprint,
			status: r.status === "accepted" || r.status === "dismissed" ? r.status : "open",
			decisionEvidence: r.decisionEvidence ? storedEvidence(r.decisionEvidence) : null,
			decisionActive: !!r.decisionId && activeDecisionIds.has(r.decisionId),
		})),
		generated,
		thresholds
	);
	await prisma.$transaction([
		...plan.remove.map((id) => prisma.raspLearningSuggestion.deleteMany({ where: { id, databaseConfigId, status: "open" } })),
		...plan.create.map((s) => prisma.raspLearningSuggestion.create({ data: { databaseConfigId, fingerprint: s.fingerprint, status: "open", ...suggestionData(s) } })),
		...plan.update.map(({ id, suggestion, reopen }) =>
			prisma.raspLearningSuggestion.updateMany({
				where: { id, databaseConfigId },
				data: {
					...suggestionData(suggestion),
					...(reopen ? { status: "open", decisionId: null, decidedByUserId: null, decidedAt: null } : {}),
				},
			})
		),
		prisma.raspLearningSettings.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, ...DEFAULT_LEARNING_THRESHOLDS, ...thresholds, lastRunAt: now },
			update: { lastRunAt: now },
		}),
	]);
	const reopened = plan.update.filter((u) => u.reopen).length;
	return { databaseConfigId, suggested: generated.length, created: plan.create.length, refreshed: plan.update.length - reopened, reopened, removed: plan.remove.length, unavailable };
}

/** The scheduled job: every project environment with learning on, one after another. */
export async function runLearningForAll(now = new Date()) {
	const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true, project: { select: { organisationId: true } } } });
	const results: (LearningRunResult | { databaseConfigId: string; error: string })[] = [];
	// SHIELD: product modules — runtime protection is Security's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const config of configs) {
		if (!isValidTenantId(config.id)) continue;
		if (!(await gate.allows(config.project?.organisationId))) continue;
		try {
			results.push(await runLearning(config.id, now));
		} catch (err) {
			consoleLog(`RASP learning failed for ${config.id}: ${err instanceof Error ? err.name : "error"}`);
			results.push({ databaseConfigId: config.id, error: "failed" });
		}
	}
	const ok = results.filter((r): r is LearningRunResult => !("error" in r));
	return {
		scanned: results.length,
		suggested: ok.reduce((sum, r) => sum + r.suggested, 0),
		created: ok.reduce((sum, r) => sum + r.created, 0),
		reopened: ok.reduce((sum, r) => sum + r.reopened, 0),
		failed: results.length - ok.length,
		skippedOrganisations: gate.skipped(),
	};
}

// ---- Reading suggestions --------------------------------------------------------

function view(row: SuggestionRow): LearningSuggestionView | null {
	const proposal = storedProposal(row.proposal);
	if (!proposal || (row.kind !== "allow" && row.kind !== "rule" && row.kind !== "mode")) return null;
	return {
		id: row.id,
		kind: row.kind as LearningKind,
		app: row.app,
		attack: row.attack,
		rule: row.rule,
		route: row.route,
		proposal,
		evidence: storedEvidence(row.evidence),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** The environment's open suggestions, newest evidence first. */
export async function listSuggestions(databaseConfigId: string): Promise<LearningSuggestionView[]> {
	const rows = (await prisma.raspLearningSuggestion.findMany({
		where: { databaseConfigId, status: "open" },
		orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
		take: MAX_SUGGESTIONS_READ,
	})) as SuggestionRow[];
	return rows.map(view).filter((v): v is LearningSuggestionView => !!v);
}

// ---- Accept and dismiss -------------------------------------------------------

export type AcceptRefusal = "not_found" | "invalid" | "value_required" | "conflict" | "rule_exists" | "rules_full" | DecisionRefusal;

export type AcceptResult =
	| {
			ok: true;
			suggestion: LearningSuggestionView;
			decision: RaspQueueDecisionView;
			change: QueueChange;
			before: RaspSettings | null;
			after: RaspSettings | null;
			rule: RaspCustomRule | null;
	  }
	| { ok: false; reason: AcceptRefusal };

/**
 * Accepts an open suggestion of this environment through the decision
 * queue: an allow entry as a false positive with that entry, a mode as a
 * block decision, a rule as a custom-rule decision. The suggestion is marked
 * accepted only when the decision was recorded.
 */
export async function acceptSuggestion(
	databaseConfigId: string,
	id: string,
	input: { value?: string; note: string },
	userId: string | null,
	patchTitle: string,
	now = new Date()
): Promise<AcceptResult> {
	// Scoped by the environment as well as the id: another project's suggestion reads as not found.
	const row = (await prisma.raspLearningSuggestion.findFirst({ where: { id, databaseConfigId, status: "open" } })) as SuggestionRow | null;
	if (!row) return { ok: false, reason: "not_found" };
	const suggestion = view(row);
	const key = parseQueueKey({ app: row.app, attack: row.attack, rule: row.rule, route: row.route });
	if (!suggestion || !key.ok) return { ok: false, reason: "invalid" };
	const proposal = suggestion.proposal;

	let decision: RaspQueueDecisionView;
	let change: QueueChange;
	let before: RaspSettings | null = null;
	let after: RaspSettings | null = null;
	let rule: RaspCustomRule | null = null;
	if (proposal.kind === "rule") {
		rule = learnedRule(row.app, proposal);
		if (!rule) return { ok: false, reason: "invalid" };
		const result = await decideCustomRule(databaseConfigId, key.key, rule, input.note, userId, now);
		if (!result.ok) return { ok: false, reason: result.reason };
		decision = result.decision;
		change = result.change;
	} else {
		// The reviewer always names the entry: nothing learned is allow-listed without a person typing it.
		const value = proposal.kind === "allow" ? input.value?.trim() || "" : "";
		if (proposal.kind === "allow" && !value) return { ok: false, reason: "value_required" };
		const result = await decideQueueItem(
			databaseConfigId,
			{ ...key.key, action: proposal.kind === "allow" ? "false_positive" : "block", ...(value ? { value } : {}), methods: [], markers: [], enforce: false, note: input.note },
			userId,
			patchTitle,
			now
		);
		if (!result.ok) return { ok: false, reason: result.reason };
		decision = result.decision;
		change = result.change;
		before = result.before;
		after = result.after;
	}
	await prisma.raspLearningSuggestion.updateMany({
		where: { id, databaseConfigId, status: "open" },
		data: { status: "accepted", decisionId: decision.id, decisionEvidence: row.evidence as Prisma.InputJsonValue, decidedByUserId: userId, decidedAt: now },
	});
	return { ok: true, suggestion, decision, change, before, after, rule };
}

/** Dismisses an open suggestion of this environment; it stays dismissed until the evidence changes materially. */
export async function dismissSuggestion(databaseConfigId: string, id: string, userId: string | null, now = new Date()): Promise<LearningSuggestionView | null> {
	const row = (await prisma.raspLearningSuggestion.findFirst({ where: { id, databaseConfigId, status: "open" } })) as SuggestionRow | null;
	if (!row) return null;
	const updated = await prisma.raspLearningSuggestion.updateMany({
		where: { id, databaseConfigId, status: "open" },
		data: { status: "dismissed", decisionEvidence: row.evidence as Prisma.InputJsonValue, decidedByUserId: userId, decidedAt: now },
	});
	return updated.count ? view(row) : null;
}
