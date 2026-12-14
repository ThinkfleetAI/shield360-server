import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import type { AlertEventInput } from "@/lib/alerts/emit";
import {
	ALERT_LOOKBACK_MS,
	SILENT_AFTER_MS,
	buildCoverage,
	hookReportOf,
	hookTransition,
	type CoverageKind,
	type CoverageReport,
} from "@/lib/platform/collector/coverage";

// SHIELD: enforcement coverage — reading and alerting (coverage.ts holds the
// model; this file is the database side).
//
// Two alerts, each once per episode:
//
//   enforcement.point_silent  a device stopped calling in for longer than its
//                             kind's threshold. Raised by the alerts job every
//                             five minutes. The episode is the device's
//                             lastSeenAt: silentAlertedFor records the one an
//                             alert fired for, so the device must call in
//                             again (moving lastSeenAt) before it can alert again.
//   collector.tamper          a coding agent's hooks were removed from a
//                             computer — gone from an agent still on it, or put
//                             back by the collector's hourly pass. Raised as
//                             the heartbeat arrives. hooksAlertedAt is set
//                             while the gap is open and cleared once a report
//                             shows every hooked agent hooked again.
//
// Both claims are a conditional update before the alert is sent, so two pods
// (or two overlapping runs) raise it once — the pattern of the personal AI
// account alert (AiAccountIdentity.alertedAt). Alerts name the kind of
// enforcement point and carry the device's host name as an attribute (the
// detections' "machine" dimension); never the person.

export const SILENT_ALERT_KIND = "enforcement.point_silent";
export const TAMPER_ALERT_KIND = "collector.tamper";
export const COVERAGE_LINK = "/visibility/coverage";
/** At most this many silent alerts per run; the rest are raised on the next. */
export const MAX_SILENT_ALERTS_PER_RUN = 200;

const KINDS: CoverageKind[] = ["machine", "browser", "proxy", "ide"];
// SHIELD: a Shield360 Edge instance serves many people, as a proxy does.
const kindOf = (value: string): CoverageKind =>
	value === "edge" ? "proxy" : value === "browser" || value === "proxy" || value === "ide" ? value : "machine";

export type CoverageDeps = {
	now: () => Date;
	emit: (input: AlertEventInput) => Promise<void>;
	scopeOf: (databaseConfigId: string) => Promise<{ organisationId: string; projectId: string } | null>;
};

async function liveScopeOf(databaseConfigId: string) {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	const organisationId = config?.project?.organisationId;
	return organisationId && config?.projectId ? { organisationId, projectId: config.projectId } : null;
}

const liveDeps: CoverageDeps = {
	now: () => new Date(),
	emit: async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input),
	scopeOf: liveScopeOf,
};

const DEVICE_SELECT = {
	id: true,
	kind: true,
	hostname: true,
	username: true,
	osType: true,
	collectorVersion: true,
	enrolledAt: true,
	lastSeenAt: true,
	codingAgents: true,
	codingHooks: true,
	codingHooksReportedAt: true,
} as const;

/**
 * Each OS account's sign-in email, where an identity connector mapped it.
 * Optional: without a directory (or its table) people are matched by name only.
 */
async function directoryEmails(tenantId: string): Promise<Map<string, string>> {
	try {
		const { directoryByUser } = await import("@/lib/platform/identity/read");
		const rows = await directoryByUser(tenantId);
		const out = new Map<string, string>();
		rows.forEach((value, userName) => {
			if (value.upn) out.set(userName, value.upn);
		});
		return out;
	} catch {
		return new Map();
	}
}

/** The environment's coverage: every device still enrolled, and the people behind them. */
export async function loadCoverage(tenantId: string, now = Date.now()): Promise<CoverageReport> {
	const rows = await prisma.collectorDevice.findMany({
		where: { databaseConfigId: tenantId, revokedAt: null },
		select: DEVICE_SELECT,
		take: 10_000,
	});
	const directory = await directoryEmails(tenantId);
	return buildCoverage(
		rows.map((row) => ({ ...row, kind: kindOf(row.kind) })),
		now,
		directory
	);
}

// ---------------------------------------------------------------- hook reports

/**
 * Stores the hook state a computer's heartbeat carried and raises the
 * "hooks removed" alert when it shows a removal. Batches without a hook report
 * (no heartbeat, or a collector that does not send one) change nothing.
 * Never throws: ingest must not fail over it.
 */
export async function recordHookReport(
	collector: { id: string; databaseConfigId: string; hostname: string; kind: string },
	events: unknown[],
	deps: CoverageDeps = liveDeps
): Promise<void> {
	if (kindOf(collector.kind) !== "machine") return;
	const report = hookReportOf(events);
	if (!report) return;
	try {
		const device = await prisma.collectorDevice.findUnique({
			where: { id: collector.id },
			select: { codingHooksEver: true, hooksAlertedAt: true },
		});
		if (!device) return;
		const change = hookTransition(device.codingHooksEver, report);
		const now = deps.now();
		await prisma.collectorDevice.update({
			where: { id: collector.id },
			data: {
				codingAgents: report.detected,
				codingHooks: report.installed,
				codingHooksEver: change.ever,
				codingHooksReportedAt: now,
			},
		});
		const removed = Array.from(new Set([...change.removed, ...change.restored])).sort();
		if (!removed.length) {
			// The gap is closed: the next removal is a new episode.
			if (device.hooksAlertedAt) {
				await prisma.collectorDevice.updateMany({ where: { id: collector.id, hooksAlertedAt: { not: null } }, data: { hooksAlertedAt: null } });
			}
			return;
		}
		const claimed = await prisma.collectorDevice.updateMany({
			where: { id: collector.id, hooksAlertedAt: null },
			data: { hooksAlertedAt: now },
		});
		if (claimed.count !== 1) return;
		const scope = await deps.scopeOf(collector.databaseConfigId);
		if (!scope) return;
		const m = getMessage();
		// Put back by the collector already, or still missing.
		const stillMissing = change.removed.length > 0;
		await deps.emit({
			...scope,
			databaseConfigId: collector.databaseConfigId,
			kind: TAMPER_ALERT_KIND,
			severity: stillMissing ? "critical" : "warning",
			title: stillMissing ? m.COVERAGE_ALERT_HOOKS_REMOVED_TITLE(removed.length) : m.COVERAGE_ALERT_HOOKS_RESTORED_TITLE(removed.length),
			body: m.COVERAGE_ALERT_HOOKS_BODY(removed.join(", ")),
			link: COVERAGE_LINK,
			dedupeKey: `coverage:hooks:${collector.id}:${now.getTime()}`,
			attributes: { reason: "hooks_removed", agents: removed.join(","), restored: !stillMissing, hostName: collector.hostname, deviceKind: "machine" },
		});
	} catch (err) {
		consoleLog(`Coverage: could not record hook state: ${err instanceof Error ? err.message : String(err)}`);
	}
}

// ---------------------------------------------------------------- silent devices

export type SilentRunResult = { checked: number; alerts: number; failed: number };

/**
 * Raises "enforcement point silent" for every enrolled device that went quiet
 * past its kind's threshold, once per silence. Devices quiet far longer than
 * that when first noticed are left to the Coverage page (ALERT_LOOKBACK_MS).
 */
export async function runSilentDeviceAlerts(deps: CoverageDeps = liveDeps): Promise<SilentRunResult> {
	const m = getMessage();
	const now = deps.now().getTime();
	const scopes = new Map<string, Promise<{ organisationId: string; projectId: string } | null>>();
	const scopeOf = (id: string) => {
		let pending = scopes.get(id);
		if (!pending) {
			pending = deps.scopeOf(id).catch(() => null);
			scopes.set(id, pending);
		}
		return pending;
	};
	const result: SilentRunResult = { checked: 0, alerts: 0, failed: 0 };
	for (const kind of KINDS) {
		const after = SILENT_AFTER_MS[kind];
		const rows = await prisma.collectorDevice.findMany({
			where: {
				kind,
				revokedAt: null,
				lastSeenAt: { lt: new Date(now - after), gte: new Date(now - after - ALERT_LOOKBACK_MS) },
			},
			select: { id: true, databaseConfigId: true, hostname: true, lastSeenAt: true, silentAlertedFor: true },
			orderBy: { lastSeenAt: "desc" },
			take: 5_000,
		});
		for (const row of rows) {
			result.checked += 1;
			const lastSeenAt = row.lastSeenAt;
			if (!lastSeenAt || row.silentAlertedFor?.getTime() === lastSeenAt.getTime()) continue;
			if (result.alerts >= MAX_SILENT_ALERTS_PER_RUN) return result;
			try {
				const claimed = await prisma.collectorDevice.updateMany({
					where: { id: row.id, lastSeenAt, silentAlertedFor: row.silentAlertedFor },
					data: { silentAlertedFor: lastSeenAt },
				});
				if (claimed.count !== 1) continue;
				const scope = await scopeOf(row.databaseConfigId);
				if (!scope) continue;
				const hours = Math.max(1, Math.floor((now - lastSeenAt.getTime()) / 3_600_000));
				await deps.emit({
					...scope,
					databaseConfigId: row.databaseConfigId,
					kind: SILENT_ALERT_KIND,
					severity: kind === "proxy" ? "critical" : "warning",
					title: m.COVERAGE_ALERT_SILENT_TITLE(kind),
					body: m.COVERAGE_ALERT_SILENT_BODY(kind, hours),
					link: COVERAGE_LINK,
					dedupeKey: `coverage:silent:${row.id}:${lastSeenAt.getTime()}`,
					occurredAt: new Date(now),
					attributes: { deviceKind: kind, hostName: row.hostname, silentHours: hours },
				});
				result.alerts += 1;
			} catch (err) {
				result.failed += 1;
				consoleLog(`Coverage: silent alert failed: ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}
	return result;
}
