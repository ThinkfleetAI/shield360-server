import prisma from "@/lib/prisma";
import type { ChangeEvent } from "@/lib/behavior/correlate";

// SHIELD: AI analyst — what else was going on when an alert fired, for the
// investigation's tools. Each read is bound to the alert's environment
// (databaseConfigId) and to a window that ends shortly after the alert:
//
//   recentChanges     flag changes, settings changes and new releases (the
//                     behavior engine's change sources), newest first, each
//                     with how many minutes before the alert it happened
//   behaviorFindings  the behavior engine's findings that overlap the window
//                     (spikes, drops, drift, predictions, new log patterns)
//   errorIssues       error groups seen in the window: type, top frame, count,
//                     releases and whether it is new. The normalized message
//                     is free text, so it is only included when the
//                     organization keeps free text (Data retention).
//
// Labels are keys, actions and code locations: never who made a change, a
// flag's value, or request contents.

export const CONTEXT_MAX_HOURS = 24;
const TAIL_MS = 15 * 60_000;
const HOUR_MS = 3_600_000;
const CHANGE_LIMIT = 30;
const FINDING_LIMIT = 20;
const ISSUE_LIMIT = 15;

export type ContextScope = {
	organisationId: string;
	projectId: string | null;
	databaseConfigId: string;
	firedAt: Date;
};

export type ContextWindow = { from: Date; to: Date };

export function contextWindow(firedAt: Date, hours: number): ContextWindow {
	const h = Math.min(Math.max(1, Math.round(hours)), CONTEXT_MAX_HOURS);
	return { from: new Date(firedAt.getTime() - h * HOUR_MS), to: new Date(firedAt.getTime() + TAIL_MS) };
}

export type ChangeView = { kind: string; label: string; app: string | null; at: string; minutesBeforeAlert: number };

/** Changes, filtered to the app (changes naming no app are kept), newest first. */
export function changesView(changes: ChangeEvent[], app: string | null, firedAt: Date, window: ContextWindow): ChangeView[] {
	return changes
		.filter((c) => Number.isFinite(c.at) && c.at >= window.from.getTime() && c.at <= window.to.getTime())
		.filter((c) => !app || !c.entity || c.entity === app)
		.sort((a, b) => b.at - a.at)
		.slice(0, CHANGE_LIMIT)
		.map((c) => ({
			kind: c.kind,
			label: c.label.slice(0, 120),
			app: c.entity ?? null,
			at: new Date(c.at).toISOString(),
			minutesBeforeAlert: Math.round((firedAt.getTime() - c.at) / 60_000),
		}));
}

export async function recentChanges(scope: ContextScope, app: string | null, hours: number): Promise<{ window: ContextWindow; changes: ChangeView[]; releasesRead: boolean }> {
	const window = contextWindow(scope.firedAt, hours);
	const [{ changes }, { deploysFrom }, { releasesQuery }, { liveTenantIO }] = await Promise.all([
		import("@/lib/behavior/live"),
		import("@/lib/behavior/correlate"),
		import("@/lib/behavior/sql"),
		import("@/lib/behavior/clickhouse"),
	]);
	const tenant = { id: scope.databaseConfigId, projectId: scope.projectId ?? "", organisationId: scope.organisationId };
	const flagsAndSettings = await changes(tenant, window.from, window.to).catch(() => [] as ChangeEvent[]);
	let deploys: ChangeEvent[] = [];
	let releasesRead = false;
	try {
		const io = await liveTenantIO(scope.databaseConfigId, AbortSignal.timeout(20_000), 1);
		const q = releasesQuery(window.to.getTime());
		const rows = (await io.read(q.sql, q.params)) as Record<string, unknown>[];
		deploys = deploysFrom(
			rows.map((r) => ({ entity: String(r.entity ?? ""), release: String(r.release ?? ""), firstAt: Number(r.first ?? 0) * 1000 })),
			window.from.getTime()
		);
		releasesRead = true;
	} catch {
		// No behavior series yet, or ClickHouse is busy: flag and settings changes still answer.
	}
	return { window, changes: changesView([...flagsAndSettings, ...deploys], app, scope.firedAt, window), releasesRead };
}

export type BehaviorFindingContext = {
	kind: string;
	category: string;
	signal: string;
	app: string;
	severity: string;
	status: string;
	value: number;
	firstSeenAt: string;
	lastSeenAt: string;
	correlatedChange: unknown;
};

export async function behaviorFindingsNear(scope: ContextScope, app: string | null, hours: number): Promise<{ window: ContextWindow; findings: BehaviorFindingContext[] }> {
	const window = contextWindow(scope.firedAt, hours);
	const rows = await prisma.behaviorFinding.findMany({
		where: {
			organisationId: scope.organisationId,
			databaseConfigId: scope.databaseConfigId,
			...(app ? { entity: app } : {}),
			lastSeenAt: { gte: window.from },
			firstSeenAt: { lte: window.to },
		},
		select: { kind: true, category: true, signal: true, entity: true, severity: true, status: true, value: true, firstSeenAt: true, lastSeenAt: true, evidence: true },
		orderBy: { lastSeenAt: "desc" },
		take: FINDING_LIMIT,
	});
	return {
		window,
		findings: rows.map((r) => ({
			kind: r.kind,
			category: r.category,
			signal: r.signal,
			app: r.entity,
			severity: r.severity,
			status: r.status,
			value: r.value,
			firstSeenAt: r.firstSeenAt.toISOString(),
			lastSeenAt: r.lastSeenAt.toISOString(),
			// Only the change link: other evidence fields can carry sample values.
			correlatedChange: r.evidence && typeof r.evidence === "object" ? ((r.evidence as Record<string, unknown>).correlatedChange ?? null) : null,
		})),
	};
}

export type ErrorIssueContext = {
	exceptionType: string;
	culprit: string;
	app: string;
	status: string;
	count: number;
	firstSeen: string;
	lastSeen: string;
	newInWindow: boolean;
	releases: string[];
	traceId: string | null;
	/** The normalized message, only when the organization keeps free text. */
	errorMessage?: string;
};

export async function errorIssuesNear(
	scope: ContextScope,
	app: string | null,
	hours: number,
	includeMessages: boolean
): Promise<{ window: ContextWindow; issues: ErrorIssueContext[]; messagesIncluded: boolean }> {
	const window = contextWindow(scope.firedAt, hours);
	const rows = await prisma.errorIssue.findMany({
		where: {
			organisationId: scope.organisationId,
			databaseConfigId: scope.databaseConfigId,
			...(app ? { service: app } : {}),
			lastSeen: { gte: window.from },
			firstSeen: { lte: window.to },
		},
		select: { exceptionType: true, culprit: true, service: true, status: true, count: true, firstSeen: true, lastSeen: true, releases: true, lastTraceId: true, message: true },
		orderBy: { lastSeen: "desc" },
		take: ISSUE_LIMIT,
	});
	return {
		window,
		messagesIncluded: includeMessages,
		issues: rows.map((r) => ({
			exceptionType: r.exceptionType.slice(0, 120),
			culprit: r.culprit.slice(0, 200),
			app: r.service,
			status: r.status,
			count: Number(r.count),
			firstSeen: r.firstSeen.toISOString(),
			lastSeen: r.lastSeen.toISOString(),
			newInWindow: r.firstSeen >= window.from,
			releases: r.releases.slice(-3),
			traceId: r.lastTraceId,
			...(includeMessages ? { errorMessage: r.message.slice(0, 300) } : {}),
		})),
	};
}
