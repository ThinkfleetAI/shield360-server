import prisma from "@/lib/prisma";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { checkRunner, evaluateFramework } from "./evaluate";
import { readControlEvidence, type ControlSources } from "./sources";
import {
	CONTROL_HISTORY_RETENTION_DAYS,
	CONTROL_HISTORY_BREACH_WINDOW_DAYS,
	CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
	CHECK_WINDOWS,
	FINDINGS_WINDOW,
	addDays,
	controlHistory,
	dayKey,
	isCheckStatus,
	isReasonCode,
	parseDay,
	previousUtcDay,
	snapshotRows,
	startOfUtcDay,
	windowDaysOf,
	type CheckWindowKind,
	type ControlDay,
	type ControlHistoryReport,
	type SnapshotRow,
} from "./history-model";
import { DEFAULT_PERIOD, type EvidenceCheckId } from "./types";

// SHIELD: control status history — writing and reading the daily snapshots.
//
// Once a day (history-cron.ts) every database config that belongs to a
// project is evaluated for the UTC day that just ended. The evidence is read
// twice, over two windows ending with that day (history-model.ts):
//
//   presence  CONTROL_HISTORY_PRESENCE_WINDOW_DAYS: "is it on, is it running,
//             did anything happen" checks, so a quiet weekend is not a failure;
//   breach    CONTROL_HISTORY_BREACH_WINDOW_DAYS: checks that count what went
//             through, so an incident shows on its own day and not for a week.
//
// Each check is run on the evidence of its window (CHECK_WINDOWS), each
// framework's controls are evaluated as the Controls page evaluates them, and
// one row per control replaces whatever was stored for that environment and
// day. So running a day twice leaves one copy, and one environment that cannot
// be read or written is logged and counted while the others carry on. Rows
// past the retention are deleted by the same run.
//
// What a row keeps is in history-model.ts: status, checks counted by status
// and check ids. Checks that read configuration (is a policy on, is an alert
// rule enabled) read it as it is when the job runs, just after the day ends.

export type SnapshotDeps = {
	/** The evidence for the `windowDays` UTC days ending with `day`, read as at that day's last moment. */
	evidence: (tenantId: string, day: Date, windowDays: number) => Promise<ControlSources>;
};

/** Reads the `windowDays` UTC days ending with `day`; "now" is the day's last moment. */
export const readDayEvidence = (tenantId: string, day: Date, windowDays: number) => {
	const start = startOfUtcDay(day);
	const end = new Date(addDays(start, 1).getTime() - 1);
	return readControlEvidence(tenantId, DEFAULT_PERIOD, end, { start: addDays(start, 1 - windowDays), end });
};

const liveDeps: SnapshotDeps = { evidence: readDayEvidence };

/** Every framework's controls, each check run on the evidence of its window. */
export function evaluateDay(evidence: Record<CheckWindowKind, ControlSources["evidence"]>) {
	const runs = { presence: checkRunner(evidence.presence), breach: checkRunner(evidence.breach) };
	const run = (id: EvidenceCheckId) => runs[CHECK_WINDOWS[id]](id);
	// The findings roll-up and the Statement of Applicability read the evidence evaluateFramework is given.
	return POLICY_PACKS.map((pack) => evaluateFramework(pack, evidence[FINDINGS_WINDOW], run));
}

/** Evaluates one environment for one UTC day and replaces that day's rows. Returns how many controls were written. */
export async function writeControlSnapshots(databaseConfigId: string, day: Date, deps: SnapshotDeps = liveDeps): Promise<{ controls: number; unavailable: string[] }> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("invalid database config id");
	const date = startOfUtcDay(day);
	// One after the other: the environments are already read one at a time.
	const presence = await deps.evidence(databaseConfigId, date, windowDaysOf("presence"));
	const breach = await deps.evidence(databaseConfigId, date, windowDaysOf("breach"));
	const unavailable = Array.from(new Set([...presence.unavailable, ...breach.unavailable]));
	const rows: SnapshotRow[] = snapshotRows(evaluateDay({ presence: presence.evidence, breach: breach.evidence }));
	await prisma.$transaction([
		prisma.controlStatusSnapshot.deleteMany({ where: { databaseConfigId, day: date } }),
		prisma.controlStatusSnapshot.createMany({
			data: rows.map((r) => ({
				...r,
				databaseConfigId,
				day: date,
				presenceWindowDays: CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
				breachWindowDays: CONTROL_HISTORY_BREACH_WINDOW_DAYS,
			})),
		}),
	]);
	return { controls: rows.length, unavailable };
}

export type SnapshotRunResult = { databaseConfigId: string; controls: number; unavailable?: string[]; error?: string };

/** Deletes snapshots older than the retention, for every environment. */
export async function pruneControlSnapshots(now = new Date()): Promise<number> {
	const cutoff = addDays(startOfUtcDay(now), -CONTROL_HISTORY_RETENTION_DAYS);
	const { count } = await prisma.controlStatusSnapshot.deleteMany({ where: { day: { lt: cutoff } } });
	return count;
}

/**
 * The daily run: every database config that belongs to a project, one after
 * another, for `day` (the UTC day that ended last, by default). A failure is
 * recorded against its environment and the run goes on.
 */
export async function runControlSnapshots(now = new Date(), deps: SnapshotDeps = liveDeps, day = previousUtcDay(now)) {
	const configs = await prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true }, orderBy: { id: "asc" } });
	const results: SnapshotRunResult[] = [];
	// SHIELD: product modules — control history is Compliance's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("compliance");
	for (const config of configs) {
		if (!isValidTenantId(config.id)) continue;
		if (!(await gate.allowsConfig(config.id))) continue;
		try {
			const { controls, unavailable } = await writeControlSnapshots(config.id, day, deps);
			results.push({ databaseConfigId: config.id, controls, ...(unavailable.length ? { unavailable } : {}) });
		} catch (err) {
			const message = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			consoleLog(`Control history snapshot failed for ${config.id}: ${message}`);
			results.push({ databaseConfigId: config.id, controls: 0, error: message });
		}
	}
	let pruned = 0;
	try {
		pruned = await pruneControlSnapshots(now);
	} catch (err) {
		consoleLog(`Control history retention failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
	return {
		day: dayKey(startOfUtcDay(day)),
		environments: results.length,
		written: results.filter((r) => !r.error).length,
		failed: results.filter((r) => r.error).length,
		controls: results.reduce((n, r) => n + r.controls, 0),
		pruned,
		results,
	};
}

type StoredRow = {
	framework: string;
	controlId: string;
	day: Date;
	status: string;
	checksMet: number;
	checksGap: number;
	checksNoEvidence: number;
	checksNotApplicable: number;
	reasons: string[];
};

function toControlDay(row: StoredRow): ControlDay | null {
	if (!isCheckStatus(row.status)) return null;
	return {
		day: dayKey(row.day),
		status: row.status,
		checks: { met: row.checksMet, gap: row.checksGap, no_evidence: row.checksNoEvidence, not_applicable: row.checksNotApplicable },
		reasons: (row.reasons || []).filter(isReasonCode),
	};
}

/**
 * One environment's history for a range, by framework: every control of each
 * framework asked for, with its recorded days and its summary over the range.
 * `from` and `to` are already validated (history-model.ts).
 */
export async function readControlHistory(
	databaseConfigId: string,
	frameworks: string[],
	from: string,
	to: string
): Promise<ControlHistoryReport[]> {
	if (!isValidTenantId(databaseConfigId)) throw new Error("invalid database config id");
	const start = parseDay(from);
	const end = parseDay(to);
	if (!start || !end) throw new Error("invalid range");
	const [rows, first] = await Promise.all([
		prisma.controlStatusSnapshot.findMany({
			where: { databaseConfigId, framework: { in: frameworks }, day: { gte: start, lte: end } },
			select: { framework: true, controlId: true, day: true, status: true, checksMet: true, checksGap: true, checksNoEvidence: true, checksNotApplicable: true, reasons: true },
			orderBy: [{ day: "asc" }],
		}),
		prisma.controlStatusSnapshot.findFirst({ where: { databaseConfigId }, select: { day: true }, orderBy: { day: "asc" } }),
	]);
	const byControl = new Map<string, ControlDay[]>();
	for (const row of rows as StoredRow[]) {
		const day = toControlDay(row);
		if (!day) continue;
		const key = `${row.framework}\u0000${row.controlId}`;
		const list = byControl.get(key) ?? [];
		list.push(day);
		byControl.set(key, list);
	}
	const firstRecordedDay = first ? dayKey(first.day) : null;
	return frameworks.map((framework) => {
		const pack = POLICY_PACKS.find((p) => p.framework === framework);
		const ids = pack ? pack.controls.map((c) => c.control_id) : [];
		return {
			framework,
			from,
			to,
			firstRecordedDay,
			presenceWindowDays: CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
			breachWindowDays: CONTROL_HISTORY_BREACH_WINDOW_DAYS,
			retentionDays: CONTROL_HISTORY_RETENTION_DAYS,
			controls: ids.map((id) => controlHistory(id, from, to, byControl.get(`${framework}\u0000${id}`) ?? [])),
		};
	});
}
