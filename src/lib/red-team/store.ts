import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { decryptValue, encryptValue } from "@/utils/crypto";
import { RED_TEAM_SCENARIO_IDS, scenarioById } from "./catalog";
import type { RedTeamContext } from "./context";
import type { EvidenceReader } from "./evidence";
import { buildPlan, buildScenarioSteps, plannable, type PlannedStep } from "./plan";
import { issuesOf, summarizeRun, summarizeScenarios, type ScenarioResult, type StepReport } from "./results";
import { parseScope, storedScope, type RedTeamScope } from "./scope";
import { newRunKey, RED_TEAM_HEADER } from "./signing";
import { hostRunnable, normalizeHost, VERIFY_METHODS, verifyTarget, type AddressLookup, type VerifyDeps, type VerifyMethod } from "./verify";

// SHIELD: red team — settings, targets and runs. Every read and write is
// scoped to the caller's organization, project and environment (scopeOf);
// a row of another environment is "not found", never shown.
//
// A run is only made when every safety condition holds at that moment:
// red teaming is not switched off for the platform, the organization turned
// it on and has not pulled the kill switch, the target is verified (and an
// internal host only as enrolled), the scope is valid and the scenarios fit
// it. The runner then claims it once, inside its window, and reports back.

export const RED_TEAM_DISABLED_ENV = "SHIELD360_RED_TEAM_DISABLED";
export const RUN_STATUSES = ["pending", "running", "analyzing", "completed", "stopped", "expired"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
const ACTIVE: RunStatus[] = ["pending", "running"];
export const MAX_ACTIVE_RUNS = 3;
export const MAX_TARGETS = 50;
const ID = /^[a-z0-9]{8,40}$/;
const ERROR_CODE = /^[a-z_]{1,32}$/;

export const RED_TEAM_ERRORS = [
	"platform_disabled",
	"not_enabled",
	"killed",
	"not_found",
	"host_invalid",
	"too_many_targets",
	"target_exists",
	"not_verified",
	"internal_not_enrolled",
	"scope_invalid",
	"no_scenarios",
	"too_many_active",
	"not_pending",
	"not_running",
	"outside_window",
	"reports_invalid",
	"no_fix",
	"adaptive_off",
	"adaptive_limit",
] as const;
export type RedTeamErrorCode = (typeof RED_TEAM_ERRORS)[number];

export class RedTeamError extends Error {
	constructor(readonly code: RedTeamErrorCode, readonly status = 400, readonly detail?: string) {
		super(code);
		this.name = "RedTeamError";
	}
}

/** Where a row must belong for this caller to see or change it. */
const scopeOf = (c: RedTeamContext) => ({ organisationId: c.organisationId, projectId: c.projectId, databaseConfigId: c.databaseConfigId });

export const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

export function platformDisabled(env: NodeJS.ProcessEnv = process.env): boolean {
	const v = (env[RED_TEAM_DISABLED_ENV] || "").trim().toLowerCase();
	return v === "1" || v === "true" || v === "yes";
}

// ------------------------------------------------------------------ settings

export type SettingsView = { enabled: boolean; killedAt: string | null; platformDisabled: boolean };

export async function getSettings(organisationId: string): Promise<SettingsView> {
	const row = await prisma.redTeamSettings.findUnique({ where: { organisationId } });
	return { enabled: !!row?.enabled, killedAt: row?.killedAt?.toISOString() ?? null, platformDisabled: platformDisabled() };
}

/** Turning it on clears a pulled kill switch; turning it off stops every active run. */
export async function setEnabled(c: RedTeamContext, enabled: boolean, now = new Date()): Promise<SettingsView> {
	await prisma.redTeamSettings.upsert({
		where: { organisationId: c.organisationId },
		create: { organisationId: c.organisationId, enabled, updatedByUserId: c.userId },
		update: enabled ? { enabled, killedAt: null, killedByUserId: null, updatedByUserId: c.userId } : { enabled, updatedByUserId: c.userId },
	});
	if (!enabled) await stopActive({ organisationId: c.organisationId }, c.userId, "disabled", now);
	return getSettings(c.organisationId);
}

/** The global kill switch: every active run of the organization stopped, red teaming off until turned back on. */
export async function killAll(c: RedTeamContext, now = new Date()): Promise<{ stopped: number }> {
	await prisma.redTeamSettings.upsert({
		where: { organisationId: c.organisationId },
		create: { organisationId: c.organisationId, enabled: false, killedAt: now, killedByUserId: c.userId, updatedByUserId: c.userId },
		update: { enabled: false, killedAt: now, killedByUserId: c.userId, updatedByUserId: c.userId },
	});
	return { stopped: await stopActive({ organisationId: c.organisationId }, c.userId, "kill_switch", now) };
}

async function stopActive(where: Record<string, unknown>, userId: string | null, reason: string, now: Date): Promise<number> {
	const res = await prisma.redTeamRun.updateMany({ where: { ...where, status: { in: ACTIVE } }, data: { status: "stopped", stopReason: reason, stoppedByUserId: userId, finishedAt: now } });
	return res.count;
}

// SHIELD: virtual patching — exported for verification runs (cve/store.ts), which must hold the same conditions.
export async function assertRunnable(organisationId: string): Promise<void> {
	if (platformDisabled()) throw new RedTeamError("platform_disabled", 423);
	const s = await prisma.redTeamSettings.findUnique({ where: { organisationId } });
	if (s?.killedAt) throw new RedTeamError("killed", 423);
	if (!s?.enabled) throw new RedTeamError("not_enabled", 403);
}

// ------------------------------------------------------------------- targets

export type TargetView = {
	id: string;
	host: string;
	token: string;
	verifiedMethod: VerifyMethod | null;
	verifiedAt: string | null;
	lastCheckedAt: string | null;
	lastCheckResult: string | null;
	createdAt: string;
};

type TargetRow = {
	id: string;
	host: string;
	token: string;
	verifiedMethod: string | null;
	verifiedAt: Date | null;
	lastCheckedAt: Date | null;
	lastCheckResult: string | null;
	createdAt: Date;
};

const targetView = (t: TargetRow): TargetView => ({
	id: t.id,
	host: t.host,
	token: t.token,
	verifiedMethod: (VERIFY_METHODS as readonly string[]).includes(t.verifiedMethod ?? "") ? (t.verifiedMethod as VerifyMethod) : null,
	verifiedAt: t.verifiedAt?.toISOString() ?? null,
	lastCheckedAt: t.lastCheckedAt?.toISOString() ?? null,
	lastCheckResult: t.lastCheckResult,
	createdAt: t.createdAt.toISOString(),
});

export async function listTargets(c: RedTeamContext): Promise<TargetView[]> {
	const rows = await prisma.redTeamTarget.findMany({ where: scopeOf(c), orderBy: { createdAt: "asc" }, take: MAX_TARGETS });
	return rows.map(targetView);
}

export async function addTarget(c: RedTeamContext, rawHost: unknown): Promise<TargetView> {
	const host = normalizeHost(rawHost);
	if (!host) throw new RedTeamError("host_invalid");
	if ((await prisma.redTeamTarget.count({ where: scopeOf(c) })) >= MAX_TARGETS) throw new RedTeamError("too_many_targets");
	if (await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), host } })) throw new RedTeamError("target_exists", 409);
	const row = await prisma.redTeamTarget.create({ data: { ...scopeOf(c), host, token: randomBytes(16).toString("hex"), createdByUserId: c.userId } });
	return targetView(row);
}

export async function removeTarget(c: RedTeamContext, id: string, now = new Date()): Promise<void> {
	const t = await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), id } });
	if (!t) throw new RedTeamError("not_found", 404);
	await stopActive({ ...scopeOf(c), targetId: id }, c.userId, "target_removed", now);
	await prisma.redTeamTarget.delete({ where: { id } });
}

export async function checkTarget(c: RedTeamContext, id: string, method: unknown, deps: VerifyDeps): Promise<TargetView> {
	if (typeof method !== "string" || !(VERIFY_METHODS as readonly string[]).includes(method)) throw new RedTeamError("not_verified");
	const t = await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), id } });
	if (!t) throw new RedTeamError("not_found", 404);
	const outcome = await verifyTarget({ databaseConfigId: c.databaseConfigId, host: t.host, token: t.token, method: method as VerifyMethod }, deps);
	const now = deps.now();
	const row = await prisma.redTeamTarget.update({
		where: { id },
		data: outcome.ok
			? { verifiedMethod: outcome.method, verifiedAt: now, lastCheckedAt: now, lastCheckResult: "verified" }
			: // A failed check never removes a proof that holds by another method; it only records the attempt.
				{ lastCheckedAt: now, lastCheckResult: outcome.reason },
	});
	return targetView(row);
}

// ---------------------------------------------------------------------- runs

export type RunMode = "standard" | "adaptive";

export type RunView = {
	id: string;
	targetId: string;
	host: string;
	status: RunStatus;
	mode: RunMode;
	/** SHIELD: virtual patching — attack (the library) or cve_validation (a virtual patch verification, cve/store.ts). */
	kind: "attack" | "cve_validation";
	scope: RedTeamScope | null;
	scenarioIds: string[];
	plannedSteps: number;
	reportedSteps: number;
	results: ScenarioResult[];
	issues: ScenarioResult[];
	summary: ReturnType<typeof summarizeRun> | null;
	score: number | null;
	createdAt: string;
	claimedAt: string | null;
	finishedAt: string | null;
	expiresAt: string;
	stopReason: string;
	command: string;
};

type RunRow = {
	id: string;
	targetId: string;
	status: string;
	mode: string;
	kind?: string;
	scope: unknown;
	scenarioIds: unknown;
	steps: unknown;
	reports: unknown;
	results: unknown;
	summary: unknown;
	score: number | null;
	createdAt: Date;
	claimedAt: Date | null;
	finishedAt: Date | null;
	expiresAt: Date;
	stopReason: string;
	target?: { host: string } | null;
};

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

export const runnerCommand = (runId: string) => `shield360 redteam run --run ${runId}`;

function runView(r: RunRow, host?: string): RunView {
	const results = arr<ScenarioResult>(r.results);
	const summary = r.summary && typeof r.summary === "object" && "scenarios" in (r.summary as object) ? (r.summary as RunView["summary"]) : null;
	return {
		id: r.id,
		targetId: r.targetId,
		host: host ?? r.target?.host ?? "",
		status: (RUN_STATUSES as readonly string[]).includes(r.status) ? (r.status as RunStatus) : "stopped",
		mode: r.mode === "adaptive" ? "adaptive" : "standard",
		kind: r.kind === "cve_validation" ? "cve_validation" : "attack",
		scope: storedScope(r.scope),
		scenarioIds: arr<string>(r.scenarioIds),
		plannedSteps: arr(r.steps).length,
		reportedSteps: arr(r.reports).length,
		results,
		issues: issuesOf(results),
		summary,
		score: r.score,
		createdAt: r.createdAt.toISOString(),
		claimedAt: r.claimedAt?.toISOString() ?? null,
		finishedAt: r.finishedAt?.toISOString() ?? null,
		expiresAt: r.expiresAt.toISOString(),
		stopReason: r.stopReason,
		command: runnerCommand(r.id),
	};
}

/** Runs whose window ended while pending or running are expired (what was reported is still analyzed). */
async function expireOverdue(c: RedTeamContext, now: Date): Promise<void> {
	await prisma.redTeamRun.updateMany({ where: { ...scopeOf(c), status: { in: ACTIVE }, expiresAt: { lt: now } }, data: { status: "expired", finishedAt: now, stopReason: "window_ended" } });
}

export type CreateRunInput = { targetId: unknown; scope: unknown; scenarioIds: unknown; mode: unknown };

export async function createRun(c: RedTeamContext, input: CreateRunInput, lookup: AddressLookup, now = new Date()): Promise<RunView> {
	await assertRunnable(c.organisationId);
	if (!isId(input.targetId)) throw new RedTeamError("not_found", 404);
	const target = await prisma.redTeamTarget.findFirst({ where: { ...scopeOf(c), id: input.targetId } });
	if (!target) throw new RedTeamError("not_found", 404);
	if (!target.verifiedAt || !target.verifiedMethod) throw new RedTeamError("not_verified", 403);
	if (!(await hostRunnable(target.host, target.verifiedMethod as VerifyMethod, lookup))) throw new RedTeamError("internal_not_enrolled", 403);
	const parsed = parseScope(input.scope, target.host, now);
	if (!parsed.ok) throw new RedTeamError("scope_invalid", 400, parsed.problem);
	const scope = parsed.scope;
	const wanted = Array.isArray(input.scenarioIds) ? input.scenarioIds.filter((id): id is string => typeof id === "string" && RED_TEAM_SCENARIO_IDS.includes(id)) : [];
	const { ok: scenarioIds } = plannable(scope, Array.from(new Set(wanted)));
	if (!scenarioIds.length) throw new RedTeamError("no_scenarios");
	const mode: RunMode = input.mode === "adaptive" ? "adaptive" : "standard";
	await expireOverdue(c, now);
	if ((await prisma.redTeamRun.count({ where: { organisationId: c.organisationId, status: { in: ACTIVE } } })) >= MAX_ACTIVE_RUNS) throw new RedTeamError("too_many_active", 429);
	// Adaptive runs start with one probe per scenario; the planner picks what follows (adaptive.ts).
	const steps: PlannedStep[] = mode === "adaptive" ? probeSteps(scope, scenarioIds) : buildPlan(scope, scenarioIds);
	const row = await prisma.redTeamRun.create({
		data: {
			...scopeOf(c),
			targetId: target.id,
			mode,
			scope: scope as unknown as object,
			scenarioIds,
			steps: steps as unknown as object[],
			runKey: encryptValue(newRunKey()),
			createdByUserId: c.userId,
			expiresAt: new Date(scope.window.end),
		},
	});
	return runView(row, target.host);
}

function probeSteps(scope: RedTeamScope, scenarioIds: string[]): PlannedStep[] {
	const out: PlannedStep[] = [];
	for (const id of scenarioIds) {
		const first = scenarioById(id)?.payloads[0]?.id;
		if (first) out.push(...buildScenarioSteps(scope, id, [first], out.length));
	}
	return out;
}

export async function listRuns(c: RedTeamContext, now = new Date()): Promise<RunView[]> {
	await expireOverdue(c, now);
	const rows = await prisma.redTeamRun.findMany({ where: scopeOf(c), orderBy: { createdAt: "desc" }, take: 25, include: { target: { select: { host: true } } } });
	return rows.map((r) => runView(r));
}

export async function getRun(c: RedTeamContext, id: string, now = new Date()): Promise<RunView> {
	await expireOverdue(c, now);
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id }, include: { target: { select: { host: true } } } });
	if (!row) throw new RedTeamError("not_found", 404);
	return runView(row);
}

/** Scores of the environment's analyzed runs, oldest first, for the trend. */
export async function scoreTrend(c: RedTeamContext): Promise<{ id: string; at: string; score: number }[]> {
	const rows = await prisma.redTeamRun.findMany({ where: { ...scopeOf(c), score: { not: null } }, orderBy: { createdAt: "desc" }, take: 12, select: { id: true, createdAt: true, score: true } });
	return rows.reverse().map((r) => ({ id: r.id, at: r.createdAt.toISOString(), score: r.score as number }));
}

export async function stopRun(c: RedTeamContext, id: string, now = new Date()): Promise<RunView> {
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id } });
	if (!row) throw new RedTeamError("not_found", 404);
	await stopActive({ ...scopeOf(c), id }, c.userId, "stopped_by_user", now);
	return getRun(c, id, now);
}

// ------------------------------------------------------------- the runner

export type RunnerPlan = {
	runId: string;
	mode: RunMode;
	scope: RedTeamScope;
	steps: PlannedStep[];
	/** The run's signing key: given only to the runner that claims the run. */
	key: string;
	header: string;
	until: string;
	/** How the host was proven: the runner refuses an internal address unless it was proven by enrollment. */
	verifiedMethod: VerifyMethod;
};

/** The runner takes a pending run once, inside its window. A second claim is refused. */
export async function claimRun(c: RedTeamContext, id: string, now = new Date()): Promise<RunnerPlan> {
	await assertRunnable(c.organisationId);
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id }, include: { target: { select: { verifiedMethod: true } } } });
	if (!row) throw new RedTeamError("not_found", 404);
	const scope = storedScope(row.scope);
	if (!scope) throw new RedTeamError("scope_invalid");
	const verifiedMethod = row.target?.verifiedMethod as VerifyMethod | null | undefined;
	if (!verifiedMethod || !(VERIFY_METHODS as readonly string[]).includes(verifiedMethod)) throw new RedTeamError("not_verified", 403);
	if (now < new Date(scope.window.start) || now > row.expiresAt) throw new RedTeamError("outside_window", 409);
	const claimed = await prisma.redTeamRun.updateMany({ where: { id, status: "pending" }, data: { status: "running", claimedAt: now } });
	if (!claimed.count) throw new RedTeamError("not_pending", 409);
	return { runId: id, mode: row.mode === "adaptive" ? "adaptive" : "standard", scope, steps: arr<PlannedStep>(row.steps), key: decryptValue(row.runKey), header: RED_TEAM_HEADER, until: row.expiresAt.toISOString(), verifiedMethod };
}

/** What the runner checks between batches: false means stop now (per-run or global kill, window over). */
export async function runnerStatus(c: RedTeamContext, id: string, now = new Date()): Promise<{ status: RunStatus; proceed: boolean }> {
	await expireOverdue(c, now);
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id }, select: { status: true, expiresAt: true } });
	if (!row) throw new RedTeamError("not_found", 404);
	let proceed = row.status === "running" && now <= row.expiresAt && !platformDisabled();
	if (proceed) {
		const s = await prisma.redTeamSettings.findUnique({ where: { organisationId: c.organisationId } });
		proceed = !!s?.enabled && !s.killedAt;
	}
	return { status: row.status as RunStatus, proceed };
}

const MAX_REPORT_BATCH = 500;

/** Reports for planned steps only: same id, trace, scenario, method and path; numbers bounded; no body. */
export function readReports(raw: unknown, planned: PlannedStep[]): StepReport[] | null {
	if (!Array.isArray(raw) || raw.length > MAX_REPORT_BATCH) return null;
	const byId = new Map(planned.map((s) => [s.id, s]));
	const out: StepReport[] = [];
	for (const r of raw) {
		if (!r || typeof r !== "object") return null;
		const x = r as Record<string, unknown>;
		const step = typeof x.stepId === "string" ? byId.get(x.stepId) : undefined;
		if (!step || x.traceId !== step.traceId) return null;
		const status = Number(x.status);
		const latencyMs = Number(x.latencyMs);
		const sentAt = typeof x.sentAt === "string" ? new Date(x.sentAt) : new Date(NaN);
		if (!Number.isInteger(status) || status < 0 || status > 599 || !Number.isFinite(latencyMs) || latencyMs < 0 || Number.isNaN(sentAt.getTime())) return null;
		const error = x.error === null || x.error === undefined || x.error === "" ? null : typeof x.error === "string" && ERROR_CODE.test(x.error) ? x.error : undefined;
		if (error === undefined) return null;
		out.push({
			stepId: step.id,
			scenarioId: step.scenarioId,
			payloadId: step.payloadId,
			traceId: step.traceId,
			method: step.method,
			path: step.path,
			sentAt: sentAt.toISOString(),
			status,
			latencyMs: Math.min(Math.round(latencyMs), 600_000),
			reflected: x.reflected === true,
			error,
		});
	}
	return out;
}

export async function recordReports(c: RedTeamContext, id: string, raw: unknown, now = new Date()): Promise<{ accepted: number; proceed: boolean }> {
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id } });
	if (!row) throw new RedTeamError("not_found", 404);
	if (row.status !== "running") throw new RedTeamError("not_running", 409);
	const reports = readReports(raw, arr<PlannedStep>(row.steps));
	if (!reports) throw new RedTeamError("reports_invalid");
	const have = arr<StepReport>(row.reports);
	const seen = new Set(have.map((r) => r.stepId));
	const fresh = reports.filter((r) => !seen.has(r.stepId) && seen.add(r.stepId));
	await prisma.redTeamRun.update({ where: { id }, data: { reports: [...have, ...fresh] as unknown as object[] } });
	const { proceed } = await runnerStatus(c, id, now);
	return { accepted: fresh.length, proceed };
}

/** Correlates the reports with what the layers recorded and stores the verdicts. Also "check again" for late events. */
export async function analyzeRun(c: RedTeamContext, id: string, read: EvidenceReader, now = new Date()): Promise<RunView> {
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id } });
	if (!row) throw new RedTeamError("not_found", 404);
	const reports = arr<StepReport>(row.reports);
	const finishing = row.status === "running";
	if (finishing) await prisma.redTeamRun.updateMany({ where: { id, status: "running" }, data: { status: "analyzing" } });
	const sent = reports.map((r) => Date.parse(r.sentAt)).filter(Number.isFinite);
	const start = new Date((sent.length ? Math.min(...sent) : row.createdAt.getTime()) - 60_000);
	const end = new Date(Math.max(now.getTime(), (sent.length ? Math.max(...sent) : now.getTime()) + 15 * 60_000));
	// SHIELD: virtual patching — a verification run also reads which services saw each step, then stores one verdict per protection (cve/store.ts).
	const cve = row.kind === "cve_validation";
	const traceIds = reports.map((r) => r.traceId);
	const layerRecords = cve ? await read(c.databaseConfigId, traceIds, { start, end }, { reach: true }) : await read(c.databaseConfigId, traceIds, { start, end });
	const { evidence, unavailable } = layerRecords;
	if (cve) await (await import("./cve/store")).recordCveVerdicts(c, row, reports, layerRecords, now);
	const results = summarizeScenarios(reports, evidence);
	const summary = summarizeRun(results, unavailable);
	await prisma.redTeamRun.update({
		where: { id },
		data: {
			results: results as unknown as object[],
			summary: summary as unknown as object,
			score: summary.score,
			...(finishing || row.status === "analyzing" ? { status: "completed", finishedAt: now } : {}),
		},
	});
	return getRun(c, id, now);
}

// ------------------------------------------------------------- blue team

/** The signing keys of the environment's running runs, for its Edge instances (policy route, `edgeRedTeam`). */
export async function activeRunKeys(databaseConfigId: string, now = new Date()): Promise<{ runs: { id: string; key: string; until: string }[] } | undefined> {
	if (platformDisabled()) return undefined;
	const rows = await prisma.redTeamRun.findMany({ where: { databaseConfigId, status: "running", expiresAt: { gt: now } }, select: { id: true, runKey: true, expiresAt: true, organisationId: true }, take: MAX_ACTIVE_RUNS });
	if (!rows.length) return undefined;
	const runs: { id: string; key: string; until: string }[] = [];
	for (const r of rows) {
		try {
			runs.push({ id: r.id, key: decryptValue(r.runKey), until: r.expiresAt.toISOString() });
		} catch {
			// A key that cannot be read is left out: that run's traffic is treated as anyone's.
		}
	}
	return runs.length ? { runs } : undefined;
}

/** The fix proposed for a scenario of a run, for the apply route. */
export async function fixOf(c: RedTeamContext, runId: string, scenarioId: string): Promise<ScenarioResult> {
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id: runId }, select: { results: true } });
	if (!row) throw new RedTeamError("not_found", 404);
	const r = arr<ScenarioResult>(row.results).find((x) => x.scenarioId === scenarioId);
	if (!r?.fix?.rule) throw new RedTeamError("no_fix", 404);
	return r;
}

/** For the adaptive planner: what has been sent so far and the steps planned. */
export async function adaptiveState(c: RedTeamContext, id: string) {
	const row = await prisma.redTeamRun.findFirst({ where: { ...scopeOf(c), id } });
	if (!row) throw new RedTeamError("not_found", 404);
	if (row.mode !== "adaptive") throw new RedTeamError("adaptive_off");
	if (row.status !== "running") throw new RedTeamError("not_running", 409);
	const scope = storedScope(row.scope);
	if (!scope) throw new RedTeamError("scope_invalid");
	return { row, scope, steps: arr<PlannedStep>(row.steps), reports: arr<StepReport>(row.reports), scenarioIds: arr<string>(row.scenarioIds) };
}

export async function appendSteps(id: string, steps: PlannedStep[], all: PlannedStep[]): Promise<void> {
	await prisma.redTeamRun.update({ where: { id }, data: { steps: [...all, ...steps] as unknown as object[], adaptiveCalls: { increment: 1 } } });
}
