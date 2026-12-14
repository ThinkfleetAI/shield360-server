import getMessage from "@/constants/messages";
import {
	FINDING_STATUSES,
	findingAlertSeverity,
	type FindingInput,
	type FindingStatus,
	type FindingStatusChange,
} from "@/lib/managed/policy";
import { managedProvider } from "@/lib/managed/providers";
import { ManagedError } from "@/lib/managed/grants";
// SHIELD: managed tiers — response targets, first response and resolution.
import { dueState, type DueState } from "@/lib/managed/tiers";
import { findingTargetFields } from "@/lib/managed/targets";

// SHIELD: managed services — what a provider reports.
//
// A finding is written by a provider's staff member under a current grant:
// what they saw, how serious it is, what to do and which alerts, cases or
// analyst findings it concerns. The organisation reads it, and acknowledges,
// resolves or dismisses it. A new finding raises a "managed.finding" alert,
// so it reaches the channels the organisation already routes alerts to.
//
// The text is the writer's own and capped; references are ids only. A
// provider cannot read prompts, sealed names or exports, so a finding cannot
// carry what they never saw.

const db = async () => (await import("@/lib/prisma")).default;

export type FindingRow = {
	id: string;
	providerKey: string;
	providerName: string;
	authorName: string;
	severity: string;
	category: string;
	title: string;
	summary: string;
	recommendation: string | null;
	databaseConfigId: string | null;
	refs: { alerts: string[]; cases: string[]; analystFindings: string[] };
	status: string;
	statusNote: string | null;
	statusChangedAt: string | null;
	createdAt: string;
	/** SHIELD: managed tiers. */
	targetMinutes: number | null;
	targetBusinessHours: boolean;
	dueAt: string | null;
	firstResponseAt: string | null;
	responseNote: string | null;
	resolvedAt: string | null;
	due: DueState;
};

type StoredFinding = {
	id: string;
	providerKey: string;
	authorName: string;
	severity: string;
	category: string;
	title: string;
	summary: string;
	recommendation: string | null;
	databaseConfigId: string | null;
	refs: unknown;
	status: string;
	statusNote: string | null;
	statusChangedAt: Date | null;
	createdAt: Date;
	targetMinutes: number | null;
	targetBusinessHours: boolean;
	dueAt: Date | null;
	firstResponseAt: Date | null;
	responseNote: string | null;
	resolvedAt: Date | null;
};

const CLOSED = ["resolved", "dismissed"];

function refsOf(value: unknown): FindingRow["refs"] {
	const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const ids = (list: unknown) => (Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : []);
	return { alerts: ids(raw.alerts), cases: ids(raw.cases), analystFindings: ids(raw.analystFindings) };
}

function rowOf(finding: StoredFinding, now = new Date()): FindingRow {
	return {
		id: finding.id,
		providerKey: finding.providerKey,
		providerName: managedProvider(finding.providerKey)?.name ?? finding.providerKey,
		authorName: finding.authorName,
		severity: finding.severity,
		category: finding.category,
		title: finding.title,
		summary: finding.summary,
		recommendation: finding.recommendation,
		databaseConfigId: finding.databaseConfigId,
		refs: refsOf(finding.refs),
		status: finding.status,
		statusNote: finding.statusNote,
		statusChangedAt: finding.statusChangedAt ? finding.statusChangedAt.toISOString() : null,
		createdAt: finding.createdAt.toISOString(),
		targetMinutes: finding.targetMinutes,
		targetBusinessHours: finding.targetBusinessHours,
		dueAt: finding.dueAt ? finding.dueAt.toISOString() : null,
		firstResponseAt: finding.firstResponseAt ? finding.firstResponseAt.toISOString() : null,
		responseNote: finding.responseNote,
		resolvedAt: finding.resolvedAt ? finding.resolvedAt.toISOString() : null,
		due: dueState({ createdAt: finding.createdAt, dueAt: finding.dueAt, firstResponseAt: finding.firstResponseAt, closed: CLOSED.includes(finding.status) }, now),
	};
}

/**
 * SHIELD: managed tiers — the provider's working order: what still waits for
 * their first response, soonest due (overdue first), then everything else,
 * newest first.
 */
export function byDue(rows: FindingRow[]): FindingRow[] {
	const waiting = (r: FindingRow) => r.due.kind === "due" || r.due.kind === "overdue";
	return [...rows].sort((a, b) => {
		const wa = waiting(a);
		const wb = waiting(b);
		if (wa !== wb) return wa ? -1 : 1;
		if (wa && wb) return (a.dueAt ?? "").localeCompare(b.dueAt ?? "");
		return b.createdAt.localeCompare(a.createdAt);
	});
}

const ROW_SELECT = {
	id: true,
	providerKey: true,
	authorName: true,
	severity: true,
	category: true,
	title: true,
	summary: true,
	recommendation: true,
	databaseConfigId: true,
	refs: true,
	status: true,
	statusNote: true,
	statusChangedAt: true,
	createdAt: true,
	targetMinutes: true,
	targetBusinessHours: true,
	dueAt: true,
	firstResponseAt: true,
	responseNote: true,
	resolvedAt: true,
} as const;

/** The organisation's findings, newest first; `status` narrows to one. */
export async function listFindings(organisationId: string, status?: FindingStatus | null, options: { sort?: "due" | "newest"; now?: Date } = {}): Promise<FindingRow[]> {
	const prisma = await db();
	const now = options.now ?? new Date();
	const rows = await prisma.managedFinding.findMany({
		where: { organisationId, ...(status && (FINDING_STATUSES as readonly string[]).includes(status) ? { status } : {}) },
		orderBy: { createdAt: "desc" },
		take: 200,
		select: ROW_SELECT,
	});
	const out = rows.map((r) => rowOf(r, now));
	return options.sort === "due" ? byDue(out) : out;
}

/** Only ids that are the organisation's own stay on a finding; the rest are dropped rather than trusted. */
async function ownRefs(organisationId: string, refs: FindingInput["refs"]): Promise<FindingInput["refs"]> {
	const prisma = await db();
	const [alerts, cases, analystFindings] = await Promise.all([
		refs.alerts.length
			? prisma.alertEvent.findMany({ where: { id: { in: refs.alerts }, organisationId }, select: { id: true } })
			: Promise.resolve([]),
		refs.cases.length
			? prisma.securityCase.findMany({
					where: { id: { in: refs.cases }, databaseConfig: { project: { organisationId } } },
					select: { id: true },
				})
			: Promise.resolve([]),
		refs.analystFindings.length
			? prisma.analystFinding.findMany({
					where: { id: { in: refs.analystFindings }, organisationId },
					select: { id: true },
				})
			: Promise.resolve([]),
	]);
	const keep = (wanted: string[], found: { id: string }[]) => wanted.filter((id) => found.some((f) => f.id === id));
	return { alerts: keep(refs.alerts, alerts), cases: keep(refs.cases, cases), analystFindings: keep(refs.analystFindings, analystFindings) };
}

/**
 * Writes a provider's finding for the organisation. The caller has already
 * established that `author` is a provider member under a current grant of
 * `providerKey`. The environment, when given, must be the organisation's.
 * A finding resent with the same externalId returns the first one.
 */
export async function createFinding(
	organisationId: string,
	// SHIELD: managed relay — no user id for a finding that came through the relay.
	author: { userId: string | null; name: string; providerKey: string },
	input: FindingInput
): Promise<{ finding: FindingRow; created: boolean }> {
	const m = getMessage();
	const prisma = await db();
	if (input.databaseConfigId) {
		const config = await prisma.databaseConfig.findUnique({
			where: { id: input.databaseConfigId },
			select: { project: { select: { organisationId: true } } },
		});
		if (config?.project?.organisationId !== organisationId) throw new ManagedError(m.MANAGED_FINDING_INVALID_ENVIRONMENT, 404);
	}
	if (input.externalId) {
		const existing = await prisma.managedFinding.findUnique({
			where: { organisationId_externalId: { organisationId, externalId: input.externalId } },
			select: ROW_SELECT,
		});
		if (existing) return { finding: rowOf(existing), created: false };
	}
	const refs = await ownRefs(organisationId, input.refs);
	// SHIELD: managed tiers — the clock for the provider's first response starts now.
	const target = await findingTargetFields(organisationId, input.severity);
	const created = await prisma.managedFinding.create({
		data: {
			organisationId,
			databaseConfigId: input.databaseConfigId,
			providerKey: author.providerKey,
			authorUserId: author.userId,
			authorName: author.name.slice(0, 200),
			severity: input.severity,
			category: input.category,
			title: input.title,
			summary: input.summary,
			recommendation: input.recommendation,
			refs,
			externalId: input.externalId,
			...target,
		},
		select: ROW_SELECT,
	});
	const finding = rowOf(created);
	const { emitAlertEvent } = await import("@/lib/alerts/emit");
	await emitAlertEvent({
		organisationId,
		databaseConfigId: input.databaseConfigId ?? undefined,
		kind: "managed.finding",
		severity: findingAlertSeverity(input.severity),
		title: m.MANAGED_FINDING_ALERT_TITLE(finding.providerName, input.title),
		link: `/alerts/findings?finding=${finding.id}`,
		dedupeKey: `managed.finding:${finding.id}`,
		attributes: { severity: input.severity, category: input.category, provider: author.providerKey },
	});
	return { finding, created: true };
}

/** The organisation acts on a finding: acknowledges, resolves, dismisses or reopens it, with a note. */
export async function updateFindingStatus(organisationId: string, findingId: string, userId: string, change: FindingStatusChange, now = new Date()): Promise<FindingRow> {
	const m = getMessage();
	const prisma = await db();
	const updated = await prisma.managedFinding.updateMany({
		where: { id: findingId, organisationId },
		data: {
			status: change.status,
			statusNote: change.note,
			statusChangedAt: now,
			statusChangedByUserId: userId,
			// SHIELD: managed tiers — when it was resolved, for the time to resolve; reopening clears it.
			resolvedAt: CLOSED.includes(change.status) ? now : null,
		},
	});
	if (!updated.count) throw new ManagedError(m.MANAGED_FINDING_NOT_FOUND, 404);
	const row = await prisma.managedFinding.findUnique({ where: { id: findingId }, select: ROW_SELECT });
	if (!row) throw new ManagedError(m.MANAGED_FINDING_NOT_FOUND, 404);
	return rowOf(row);
}

/**
 * SHIELD: managed tiers — stops the response clock: the first time the
 * provider responds to a finding (a triage note, or an action proposed for
 * it). A later response changes the note, never the time. False when the
 * organisation has no such finding.
 */
export async function recordFirstResponse(organisationId: string, findingId: string, note: string | null, now = new Date()): Promise<boolean> {
	const prisma = await db();
	const first = await prisma.managedFinding.updateMany({ where: { id: findingId, organisationId, firstResponseAt: null }, data: { firstResponseAt: now, ...(note ? { responseNote: note } : {}) } });
	if (first.count) return true;
	if (note) {
		const later = await prisma.managedFinding.updateMany({ where: { id: findingId, organisationId }, data: { responseNote: note } });
		return later.count > 0;
	}
	return (await prisma.managedFinding.count({ where: { id: findingId, organisationId } })) > 0;
}

/** SHIELD: managed tiers — one finding of the organisation as the list shows it, or null. */
export async function findingOf(organisationId: string, findingId: string): Promise<FindingRow | null> {
	const prisma = await db();
	const row = await prisma.managedFinding.findFirst({ where: { id: findingId, organisationId }, select: ROW_SELECT });
	return row ? rowOf(row) : null;
}
