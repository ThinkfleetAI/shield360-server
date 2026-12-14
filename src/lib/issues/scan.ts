import { Cron as Croner } from "croner";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { fingerprintOf, issueTitle } from "@/lib/issues/fingerprint";
import { buildErrorLogScanQuery, buildExceptionScanQuery, MAX_SCAN_MS } from "@/lib/issues/sql";

// SHIELD: error tracking — the scanner.
//
// Every minute, where scheduled jobs run, each data source's new exceptions
// (span exception events) and error logs are read since the last scan (the
// last 15 minutes at most, ending 30 seconds ago so late writes are not
// missed), fingerprinted (lib/issues/fingerprint.ts) and counted on their
// issue (error_issues). A data source is claimed before it is read
// (error_issue_scans.lockedUntil), so several workers are safe; the
// least-recently scanned go first and one tick reads at most MAX_SOURCES.
//
//   new fingerprint      a new open issue, and an issue.new alert
//   resolved issue seen  reopened (regressed) and an issue.regression alert
//   ignored issue seen   counted, nothing else
//
// At most MAX_NEW_ALERTS issue.new alerts per data source per scan, so a
// release that breaks everything raises a handful of alerts, not hundreds.

export const SCAN_DELAY_MS = 30_000;
export const MAX_SOURCES = 50;
export const MAX_NEW_ALERTS = 10;
const LEASE_MS = 120_000;
const QUERY_SECONDS = 20;
const MAX_RELEASES = 20;

export type ScanRow = {
	service: string;
	release: string;
	type: string;
	message: string;
	stack: string;
	scope: string;
	n: number;
	firstAt: Date;
	lastAt: Date;
	traceId: string;
	spanId: string;
	source: "span" | "log";
};

export type ScanReader = (databaseConfigId: string, since: Date, until: Date) => Promise<ScanRow[]>;

const toDate = (v: unknown): Date => {
	if (v instanceof Date) return v;
	const d = new Date(`${String(v).replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(d.getTime()) ? new Date() : d;
};

function rowsOf(data: unknown, source: "span" | "log"): ScanRow[] {
	return (Array.isArray(data) ? (data as Record<string, unknown>[]) : []).map((r) => ({
		service: String(r.service ?? ""),
		release: String(r.release ?? ""),
		type: String(r.type ?? ""),
		message: String(r.message ?? ""),
		stack: String(r.stack ?? ""),
		scope: String(r.scope ?? ""),
		n: Number(r.n) || 0,
		firstAt: toDate(r.firstAt),
		lastAt: toDate(r.lastAt),
		traceId: String(r.traceId ?? ""),
		spanId: String(r.spanId ?? ""),
		source,
	}));
}

/** Reads the project's own otel_traces and otel_logs; a table not created yet reads as nothing. */
export const liveScanReader: ScanReader = async (databaseConfigId, since, until) => {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const { connectorReadDataCollector } = await import("@/lib/platform/common");
	const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
	const scope = await traceReadScope(databaseConfigId);
	const ex = buildExceptionScanQuery(scope.table, since, until);
	const logs = buildErrorLogScanQuery(since, until);
	const settings = { max_execution_time: QUERY_SECONDS };
	const [spans, logRows] = await Promise.all([
		queryScopedTracesSql(ex.sql, scope, databaseConfigId, { query_params: ex.params, clickhouse_settings: settings }),
		connectorReadDataCollector({ query: logs.sql, query_params: logs.params, clickhouse_settings: settings }, "query", databaseConfigId),
	]);
	if (spans.err && !isMissingTable(spans.err)) throw new Error(typeof spans.err === "string" ? spans.err.slice(0, 200) : "Exceptions could not be read.");
	if (logRows.err && !isMissingTable(logRows.err)) throw new Error(typeof logRows.err === "string" ? logRows.err.slice(0, 200) : "Error logs could not be read.");
	return [...rowsOf(spans.err ? [] : spans.data, "span"), ...rowsOf(logRows.err ? [] : logRows.data, "log")];
};

type Source = { databaseConfigId: string; organisationId: string; projectId: string };

type Group = ReturnType<typeof fingerprintOf> & {
	service: string;
	source: "span" | "log";
	n: number;
	firstAt: Date;
	lastAt: Date;
	traceId: string;
	spanId: string;
	releases: string[];
};

/** Rows grouped by fingerprint (several raw messages can normalise to one). */
export function groupRows(rows: ScanRow[]): Group[] {
	const groups = new Map<string, Group>();
	for (const row of rows) {
		const fp = fingerprintOf({ type: row.type, message: row.message, stack: row.stack, scope: row.scope });
		const g = groups.get(fp.fingerprint);
		if (!g) {
			groups.set(fp.fingerprint, { ...fp, service: row.service, source: row.source, n: row.n, firstAt: row.firstAt, lastAt: row.lastAt, traceId: row.traceId, spanId: row.spanId, releases: row.release ? [row.release] : [] });
			continue;
		}
		g.n += row.n;
		if (row.firstAt < g.firstAt) g.firstAt = row.firstAt;
		if (row.lastAt > g.lastAt) {
			g.lastAt = row.lastAt;
			g.traceId = row.traceId || g.traceId;
			g.spanId = row.spanId || g.spanId;
		}
		if (row.release && !g.releases.includes(row.release)) g.releases.push(row.release);
	}
	return Array.from(groups.values());
}

export type SourceSummary = { groups: number; created: number; regressed: number; skipped?: number };

// SHIELD: issue text comes straight from telemetry. Postgres refuses NUL bytes
// and lone surrogates in text columns, and a missing value must not reach a
// non-null column, so every string is cleaned before it is stored.
const MAX_TEXT = 8_000;
const MAX_FRAMES = 64_000;
export function cleanText(value: unknown, max = MAX_TEXT): string {
	if (value === null || value === undefined) return "";
	const text = String(value)
		.replace(/\u0000/g, "")
		.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
	return text.length > max ? text.slice(0, max) : text;
}

/** Applies one scan's groups to a data source's issues. */
export async function applyGroups(source: Source, groups: Group[], now: Date): Promise<SourceSummary> {
	const m = getMessage();
	const summary: SourceSummary = { groups: groups.length, created: 0, regressed: 0 };
	let alertsLeft = MAX_NEW_ALERTS;
	for (const g of groups) {
		const existing = await prisma.errorIssue.findUnique({ where: { databaseConfigId_fingerprint: { databaseConfigId: source.databaseConfigId, fingerprint: g.fingerprint } } });
		const link = (id: string) => `/telemetry/issues?issue=${encodeURIComponent(id)}`;
		const attributes = { service: g.service.slice(0, 200), ...(g.exceptionType ? { exception: g.exceptionType } : {}), ...(g.releases.length ? { release: g.releases[g.releases.length - 1] } : {}), count: g.n };
		if (!existing) {
			let issue;
			try {
				issue = await prisma.errorIssue.create({
					data: {
						...source,
						fingerprint: g.fingerprint,
						source: g.source,
						service: cleanText(g.service, 200),
						exceptionType: cleanText(g.exceptionType, 500),
						message: cleanText(g.message),
						culprit: cleanText(g.culprit, 2_000),
						frames: cleanText(g.frames, MAX_FRAMES),
						count: BigInt(g.n),
						firstSeen: g.firstAt,
						lastSeen: g.lastAt,
						releases: g.releases.slice(0, MAX_RELEASES).map((r) => cleanText(r, 200)),
						lastTraceId: g.traceId || null,
						lastSpanId: g.spanId || null,
					},
				});
			} catch (err) {
				const code = (err as { code?: string })?.code;
				if (code === "P2002") continue; // another worker created it this tick; its count is theirs
				// SHIELD: one group the database refuses must not stop the rest of the
				// scan (it used to abort the whole source every minute). Log only the
				// code and fingerprint, never the issue's text.
				summary.skipped = (summary.skipped ?? 0) + 1;
				consoleLog(`Issue scan skipped a group of ${source.databaseConfigId}: ${code ?? (err as Error)?.name ?? "error"} (fingerprint ${g.fingerprint.slice(0, 16)})`);
				continue;
			}
			summary.created += 1;
			if (alertsLeft-- > 0) {
				await emitAlertEvent({
					organisationId: source.organisationId,
					projectId: source.projectId,
					databaseConfigId: source.databaseConfigId,
					kind: "issue.new",
					severity: "warning",
					title: m.ISSUE_ALERT_NEW(issueTitle(g)),
					body: g.culprit ? m.ISSUE_ALERT_AT(g.culprit) : undefined,
					link: link(issue.id),
					dedupeKey: `issue:new:${issue.id}`,
					occurredAt: now,
					attributes,
				});
			}
			continue;
		}
		const releases = Array.from(new Set([...existing.releases, ...g.releases])).slice(-MAX_RELEASES);
		const regressed = existing.status === "resolved" && g.lastAt > (existing.resolvedAt ?? new Date(0));
		await prisma.errorIssue.update({
			where: { id: existing.id },
			data: {
				count: { increment: BigInt(g.n) },
				lastSeen: g.lastAt > existing.lastSeen ? g.lastAt : existing.lastSeen,
				releases,
				...(g.traceId ? { lastTraceId: g.traceId, lastSpanId: g.spanId || null } : {}),
				...(regressed ? { status: "open", regressedAt: now, resolvedAt: null, resolvedByEmail: null } : {}),
			},
		});
		if (regressed) {
			summary.regressed += 1;
			await emitAlertEvent({
				organisationId: source.organisationId,
				projectId: source.projectId,
				databaseConfigId: source.databaseConfigId,
				kind: "issue.regression",
				severity: "warning",
				title: m.ISSUE_ALERT_REGRESSION(issueTitle(existing)),
				body: g.releases.length ? m.ISSUE_ALERT_IN_RELEASE(g.releases[g.releases.length - 1]) : undefined,
				link: link(existing.id),
				dedupeKey: `issue:regression:${existing.id}:${now.toISOString().slice(0, 13)}`,
				occurredAt: now,
				attributes,
			});
		}
	}
	return summary;
}

/** Makes sure every data source of every project has a scan row (new ones start now). */
async function ensureSources(now: Date) {
	const configs = await prisma.databaseConfig.findMany({
		where: { projectId: { not: null } },
		select: { id: true, projectId: true, project: { select: { organisationId: true } } },
		take: 5_000,
	});
	const known = new Set((await prisma.errorIssueScan.findMany({ select: { databaseConfigId: true } })).map((s) => s.databaseConfigId));
	const missing = configs.filter((c) => !known.has(c.id) && c.projectId && c.project?.organisationId);
	if (!missing.length) return;
	await prisma.errorIssueScan.createMany({
		data: missing.map((c) => ({ databaseConfigId: c.id, organisationId: c.project!.organisationId, projectId: c.projectId!, scannedUntil: new Date(now.getTime() - SCAN_DELAY_MS - 5 * 60_000) })),
		skipDuplicates: true,
	});
}

export type ScanSummary = { sources: number; scanned: number; created: number; regressed: number; failed: number; skipped?: "busy" };

let running = false;

export async function runIssueScan({ now = new Date(), reader = liveScanReader, limit = MAX_SOURCES }: { now?: Date; reader?: ScanReader; limit?: number } = {}): Promise<ScanSummary> {
	if (running) return { sources: 0, scanned: 0, created: 0, regressed: 0, failed: 0, skipped: "busy" };
	running = true;
	try {
		await ensureSources(now);
		const until = new Date(now.getTime() - SCAN_DELAY_MS);
		const due = await prisma.errorIssueScan.findMany({
			where: { scannedUntil: { lt: until }, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			orderBy: { scannedUntil: "asc" },
			take: limit,
		});
		const summary: ScanSummary = { sources: due.length, scanned: 0, created: 0, regressed: 0, failed: 0 };
		for (const scan of due) {
			const { count } = await prisma.errorIssueScan.updateMany({
				where: { databaseConfigId: scan.databaseConfigId, scannedUntil: scan.scannedUntil, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
				data: { lockedUntil: new Date(now.getTime() + LEASE_MS) },
			});
			if (!count) continue;
			// A source far behind skips ahead: at most the last 15 minutes are read.
			const since = new Date(Math.max(scan.scannedUntil.getTime(), until.getTime() - MAX_SCAN_MS));
			try {
				const rows = await reader(scan.databaseConfigId, since, until);
				const result = await applyGroups(scan, groupRows(rows), now);
				summary.scanned += 1;
				summary.created += result.created;
				summary.regressed += result.regressed;
				await prisma.errorIssueScan.update({ where: { databaseConfigId: scan.databaseConfigId }, data: { scannedUntil: until, lockedUntil: null, lastError: null } });
			} catch (err) {
				summary.failed += 1;
				consoleLog(`Issue scan of ${scan.databaseConfigId} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
				await prisma.errorIssueScan
					.update({ where: { databaseConfigId: scan.databaseConfigId }, data: { lockedUntil: null, lastError: getMessage().ISSUE_SCAN_FAILED } })
					.catch(() => undefined);
			}
		}
		return summary;
	} finally {
		running = false;
	}
}

/** For tests. */
export function resetIssueScan() {
	running = false;
}

/** Deletes resolved or ignored issues not seen for `days` (default 90). */
export async function pruneIssues(now = new Date(), days = 90): Promise<number> {
	const { count } = await prisma.errorIssue.deleteMany({ where: { status: { in: ["resolved", "ignored"] }, lastSeen: { lt: new Date(now.getTime() - days * 86_400_000) } } });
	return count;
}

let timer: Croner | null = null;

/** Starts the scanner once per process, where scheduled jobs run. ISSUES_SCAN_SCHEDULE=off turns it off. */
export function startIssueScanner(env: Record<string, string | undefined> = process.env): boolean {
	if (timer) return true;
	const raw = (env.ISSUES_SCAN_SCHEDULE || "").trim();
	if (["off", "false", "0", "none"].includes(raw.toLowerCase())) {
		consoleLog("Issue scanning is off (ISSUES_SCAN_SCHEDULE).");
		return false;
	}
	let schedule = "20 * * * * *";
	if (raw) {
		try {
			new Croner(raw, { paused: true }).stop();
			schedule = raw;
		} catch {
			consoleLog(`ISSUES_SCAN_SCHEDULE is not a valid schedule; using ${schedule}.`);
		}
	}
	timer = new Croner(schedule, { protect: true, timezone: "UTC" }, async () => {
		try {
			await runIssueScan();
		} catch (err) {
			consoleLog(`Issue scan failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		}
	});
	return true;
}
