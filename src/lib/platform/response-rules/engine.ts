import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { decide, inCooldown, trippedHits, wantsJudge, type Guard, type Hit, type RuleForDecision } from "@/lib/platform/response-rules/decide";
import { liveJudge, maskTarget, type Judge } from "@/lib/platform/response-rules/judge";
import {
	buildAgentKeyQuery,
	buildRaspTraceQuery,
	buildRequestQuery,
	buildTraceTargetQuery,
	combineRaspRows,
	metricColumns,
	QUERY_SETTINGS,
	toWindowRow,
	type MetricColumn,
	type WindowRow,
} from "@/lib/platform/response-rules/query";
import { environmentOf, getResponseSettings, guardFor, sweepExpired, type Environment } from "@/lib/platform/response-rules/store";
import { RESPONSE_RULES_PATH, type ResponseGroup, type ResponseSettingsView, type StoredVerdict } from "@/lib/platform/response-rules/shared";
import { invalidateDelivery } from "@/lib/platform/response-rules/delivery-cache";

// SHIELD: one rules engine — this is the rules engine's threshold evaluator:
// it decides on the rule set's threshold rules (lib/security/rules/threshold.ts),
// which were response rules of their own table until they moved.
//
// SHIELD: response rules — one evaluation run. Every 30 seconds, in each
// process that runs scheduled jobs (cron.ts):
//
//   1. challenges and blocks past their TTL are recorded as expired
//   2. each environment with an enabled rule is claimed (response_rule_runs),
//      so several workers never evaluate it at once, and one evaluated in the
//      last RUN_DUE_MS is left alone
//   3. its rules share their reads: one query per kind of target in use
//      (query.ts), whatever the number of rules
//   4. each (rule, target) at or over its threshold, outside its cooldown,
//      is decided (decide.ts), with the AI judge asked first where the
//      organisation turned AI auto-block on, at most MAX_JUDGES_PER_RUN times
//      a run and MAX_JUDGES_PER_HOUR an hour per organisation
//   5. what happened is recorded (response_actions), audited as the rule (a
//      system actor), and raised as an alert unless it was only monitored
//      or skipped
//
// A challenge or block reaches Edge with its next policy read (the device
// policy route adds active ones to edgeWaf.access). Never throws.

export const RUN_DUE_MS = 25_000;
export const RUN_BUDGET_MS = 20_000;
export const MAX_ENVIRONMENTS = 200;
export const MAX_HITS_PER_RUN = 50;
export const MAX_JUDGES_PER_RUN = 3;
/** Judge runs per organisation per hour, whatever the number of environments: a swarm must not run up the bill. */
export const MAX_JUDGES_PER_HOUR = 60;
export const ALERT_KIND = "response_rule.fired";

export type ReadRows = (databaseConfigId: string, group: ResponseGroup, columns: MetricColumn[], now: Date) => Promise<WindowRow[]>;

export type EngineDeps = {
	readRows: ReadRows;
	judge: Judge;
	emitAlert: (input: Parameters<typeof import("@/lib/alerts/emit").emitAlertEvent>[0]) => Promise<unknown>;
	audit: (organisationId: string, action: string, targetId: string, metadata: Record<string, unknown>) => Promise<void>;
	guard: (env: Environment, now: Date) => Promise<Guard>;
	settings: (organisationId: string) => Promise<ResponseSettingsView>;
};

const liveReadRows: ReadRows = async (databaseConfigId, group, columns, now) => {
	const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const traces = async (built: { sql: string; params: Record<string, unknown> }) => {
		const { data, err } = await queryScopedTracesSql(built.sql, scope, databaseConfigId, { query_params: built.params, clickhouse_settings: QUERY_SETTINGS });
		if (err) throw new Error("window read failed");
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	};
	if (group === "agent_key") return (await traces(buildAgentKeyQuery(scope.table, columns, now))).map((r) => toWindowRow(r, columns));
	// SHIELD: RASP triggers — the request spans' columns in one read, runtime attacks in their own two (query.ts).
	const requestColumns = columns.filter((c) => c.trigger !== "rasp_attacks");
	const raspColumns = columns.filter((c) => c.trigger === "rasp_attacks");
	const rows = requestColumns.length ? (await traces(buildRequestQuery(scope.table, group, requestColumns, now))).map((r) => toWindowRow(r, requestColumns)) : [];
	if (!raspColumns.length) return rows;
	return mergeRows(rows, await readRaspRows(databaseConfigId, scope.table, group, raspColumns, now, traces));
};

/** SHIELD: RASP triggers — RASP findings (the shared collector table, tenant-scoped) joined to the Edge spans of their traces. */
async function readRaspRows(databaseConfigId: string, table: string, group: "client_ip" | "asn", columns: MetricColumn[], now: Date, traces: (b: { sql: string; params: Record<string, unknown> }) => Promise<Record<string, unknown>[]>): Promise<WindowRow[]> {
	const { intelligenceDataCollector } = await import("@/lib/platform/common");
	const { tenantPredicate } = await import("@/lib/platform/collector/tenant");
	const built = buildRaspTraceQuery(databaseConfigId, columns, now);
	if (!built.sql.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: QUERY_SETTINGS }, "query", databaseConfigId);
	if (err) throw new Error("RASP read failed");
	const findings = (Array.isArray(data) ? data : []) as Record<string, unknown>[];
	const spansQuery = buildTraceTargetQuery(table, group, findings.map((f) => f.trace_id as string), now, Math.max(...columns.map((c) => c.windowSeconds)));
	const spans = spansQuery ? await traces(spansQuery) : [];
	return combineRaspRows(findings, spans, columns, now);
}

/** Rows of the same target from both reads, as one. */
export function mergeRows(a: WindowRow[], b: WindowRow[]): WindowRow[] {
	const by = new Map(a.map((r) => [r.target, { ...r, metrics: { ...r.metrics }, summary: { ...r.summary }, labels: { ...r.labels } }]));
	for (const r of b) {
		const have = by.get(r.target);
		if (!have) by.set(r.target, r);
		else {
			Object.assign(have.metrics, r.metrics);
			have.summary.rasp_findings = r.summary.rasp_findings ?? 0;
			have.summary.unattributed = r.summary.unattributed ?? 0;
		}
	}
	return Array.from(by.values());
}

export const liveEngineDeps: EngineDeps = {
	readRows: liveReadRows,
	judge: liveJudge,
	emitAlert: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input),
	audit: async (organisationId, action, targetId, metadata) => {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{ category: "change", action, outcome: "success", targetType: "response_action", targetId, metadata },
			{ actorType: "system", organisationId }
		).catch(() => undefined);
	},
	guard: guardFor,
	settings: getResponseSettings,
};

/** Claims an environment for this run; false when another worker has it or it ran moments ago. */
export async function claimEnvironment(databaseConfigId: string, now: Date): Promise<boolean> {
	const { count } = await prisma.responseRuleRun.updateMany({ where: { databaseConfigId, lastRunAt: { lte: new Date(now.getTime() - RUN_DUE_MS) } }, data: { lastRunAt: now } });
	if (count) return true;
	try {
		await prisma.responseRuleRun.create({ data: { databaseConfigId, lastRunAt: now } });
		return true;
	} catch {
		// It exists (ran moments ago) or another worker just created it.
		return false;
	}
}

export type RunSummary = { environments: number; hits: number; actions: Record<string, number>; judged: number; failed: number; stoppedEarly?: boolean; skipped?: "busy" };

let running = false;

/** For tests. */
export function resetResponseRun() {
	running = false;
}

export async function runResponseRules(deps: EngineDeps = liveEngineDeps, { now = () => new Date(), budgetMs = RUN_BUDGET_MS } = {}): Promise<RunSummary> {
	const summary: RunSummary = { environments: 0, hits: 0, actions: {}, judged: 0, failed: 0 };
	if (running) return { ...summary, skipped: "busy" };
	running = true;
	try {
		const started = now();
		await sweepExpired(started).catch(() => 0);
		// SHIELD: one rules engine — the threshold rules of each environment's rule set (threshold.ts).
		const { thresholdEnvironments } = await import("@/lib/security/rules/threshold");
		const envs = await thresholdEnvironments(MAX_ENVIRONMENTS);
		for (const databaseConfigId of envs) {
			const at = now();
			if (at.getTime() - started.getTime() >= budgetMs) {
				summary.stoppedEarly = true;
				break;
			}
			if (!(await claimEnvironment(databaseConfigId, at))) continue;
			summary.environments += 1;
			try {
				await evaluateEnvironment(databaseConfigId, deps, at, summary);
			} catch (err) {
				summary.failed += 1;
				consoleLog(`Response rules for one environment failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`);
			}
		}
		return summary;
	} finally {
		running = false;
	}
}

export async function evaluateEnvironment(databaseConfigId: string, deps: EngineDeps, now: Date, summary: RunSummary): Promise<void> {
	const env = await environmentOf(databaseConfigId);
	if (!env) return;
	// SHIELD: one rules engine — the enabled threshold rules of the rule set in force (or the old table, under the rollback flag).
	const { readThresholdRules, markFired } = await import("@/lib/security/rules/threshold");
	const rules: RuleForDecision[] = await readThresholdRules(databaseConfigId);
	if (!rules.length) return;
	const hits: Hit[] = [];
	for (const group of ["client_ip", "asn", "agent_key"] as const) {
		const mine = rules.filter((r) => r.groupBy === group);
		if (!mine.length) continue;
		const columns = metricColumns(mine);
		const windowRows = await deps.readRows(databaseConfigId, group, columns, now);
		hits.push(...trippedHits(mine, columns, windowRows));
	}
	if (!hits.length) return;
	summary.hits += hits.length;

	// The cooldown: the latest record of each rule and target.
	const longest = Math.max(...rules.map((r) => r.cooldownMinutes));
	const recent = await prisma.responseAction.findMany({
		where: { databaseConfigId, ruleId: { in: Array.from(new Set(hits.map((h) => h.rule.id))) }, createdAt: { gte: new Date(now.getTime() - longest * 60_000) } },
		select: { ruleId: true, target: true, createdAt: true },
		orderBy: { createdAt: "desc" },
		take: 2000,
	});
	const last = new Map<string, Date>();
	for (const r of recent) if (!last.has(`${r.ruleId}|${r.target}`)) last.set(`${r.ruleId}|${r.target}`, r.createdAt);
	const due = hits.filter((h) => !inCooldown(last.get(`${h.rule.id}|${h.row.target}`), h.rule.cooldownMinutes, now)).slice(0, MAX_HITS_PER_RUN);
	if (!due.length) return;

	const [settings, guard] = await Promise.all([deps.settings(env.organisationId), deps.guard(env, now)]);
	let judged = 0;
	let judgeRoom = 0;
	if (due.some((h) => wantsJudge(h, settings))) {
		const lastHour = await prisma.analystRun
			.count({ where: { organisationId: env.organisationId, feature: "analyst.response", startedAt: { gte: new Date(now.getTime() - 3_600_000) } } })
			.catch(() => MAX_JUDGES_PER_HOUR);
		judgeRoom = Math.max(0, Math.min(MAX_JUDGES_PER_RUN, MAX_JUDGES_PER_HOUR - lastHour));
	}
	const m = getMessage();
	const fired = new Set<string>();
	for (const hit of due) {
		let verdict: StoredVerdict | null = null;
		if (wantsJudge(hit, settings)) {
			if (judged < judgeRoom) {
				judged += 1;
				summary.judged += 1;
				verdict = await deps.judge(
					{
						trigger: hit.rule.trigger,
						targetKind: hit.rule.groupBy,
						target: maskTarget(hit.rule.groupBy, hit.row.target),
						observed: hit.observed,
						threshold: hit.rule.threshold,
						windowSeconds: hit.rule.windowSeconds,
						summary: hit.row.summary,
						labels: hit.row.labels,
					},
					{ organisationId: env.organisationId, databaseConfigId, subjectId: hit.rule.id }
				);
			} else verdict = { unavailable: "judge_cap" };
		}
		const decision = decide(hit, guard, settings, verdict);
		const active = decision.outcome === "blocked" || decision.outcome === "challenged";
		const ttlMinutes = hit.rule.blockTtlMinutes;
		const record = await prisma.responseAction.create({
			data: {
				organisationId: env.organisationId,
				projectId: env.projectId,
				databaseConfigId,
				ruleId: hit.rule.id,
				ruleName: hit.rule.name,
				targetKind: hit.rule.groupBy,
				target: hit.row.target,
				trigger: hit.rule.trigger,
				observed: hit.observed,
				threshold: hit.rule.threshold,
				windowSeconds: hit.rule.windowSeconds,
				summary: hit.row.summary,
				intended: decision.action,
				ttlMinutes,
				mode: hit.rule.mode,
				outcome: decision.outcome,
				// SHIELD: RASP triggers — counted only where Edge saw the request; the activity says so.
				reason: decision.reason ?? (hit.rule.trigger === "rasp_attacks" ? "rasp_edge_only" : null),
				decidedBy: decision.decidedBy,
				...(verdict ? { aiVerdict: verdict as object } : {}),
				expiresAt: active ? new Date(now.getTime() + ttlMinutes * 60_000) : null,
			},
			select: { id: true },
		});
		// SHIELD: fast delivery — Edge instances asking this server see it at once.
		if (active) invalidateDelivery(databaseConfigId);
		// SHIELD: SOAR playbooks — a rule acting may start one (never throws).
		await import("@/lib/security/playbooks/hook")
			.then(({ playbooksOnResponseAction }) =>
				playbooksOnResponseAction(env, { id: record.id, ruleName: hit.rule.name, targetKind: hit.rule.groupBy, target: hit.row.target, trigger: hit.rule.trigger, outcome: decision.outcome })
			)
			.catch(() => undefined);
		summary.actions[decision.outcome] = (summary.actions[decision.outcome] || 0) + 1;
		fired.add(hit.rule.id);
		await deps.audit(env.organisationId, `response_rule.${decision.outcome}`, record.id, {
			ruleId: hit.rule.id,
			databaseConfigId,
			projectId: env.projectId,
			targetKind: hit.rule.groupBy,
			// The address is what was acted on, as for a block by hand; an agent key is its id.
			target: hit.row.target,
			action: decision.action,
			mode: hit.rule.mode,
			decidedBy: decision.decidedBy,
			reason: decision.reason ?? undefined,
			aiConfidence: verdict && !("unavailable" in verdict) ? verdict.confidence : undefined,
			aiCategory: verdict && !("unavailable" in verdict) ? verdict.category : undefined,
			aiUnavailable: verdict && "unavailable" in verdict ? verdict.unavailable : undefined,
			expiresInMinutes: active ? ttlMinutes : undefined,
		});
		if (decision.outcome !== "monitored" && decision.outcome !== "skipped") {
			// Titles and attributes go to every channel: no address or key in them.
			await deps
				.emitAlert({
					organisationId: env.organisationId,
					projectId: env.projectId,
					databaseConfigId,
					kind: ALERT_KIND,
					severity: active ? "critical" : "warning",
					title: m.RESPONSE_ALERT_TITLE(hit.rule.name, m.RESPONSE_OUTCOME_LABELS[decision.outcome]),
					body: m.RESPONSE_ALERT_BODY(m.RESPONSE_TRIGGER_LABELS[hit.rule.trigger], hit.observed, hit.rule.threshold, hit.rule.windowSeconds),
					link: RESPONSE_RULES_PATH,
					dedupeKey: `response:${record.id}`,
					attributes: { rule: hit.rule.name, outcome: decision.outcome, trigger: hit.rule.trigger, observed: hit.observed },
				})
				.catch(() => undefined);
		}
	}
	if (fired.size) await markFired(databaseConfigId, Array.from(fired), now);
}
