import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { alertKinds, isAlertSeverity } from "@/lib/alerts/kinds";
import { parsePolicyInput, readLevels, type PolicyInput } from "@/lib/incidents/policy";
import { onCallAt, parseOverrideInput, parseScheduleInput, type ScheduleInput } from "@/lib/incidents/schedule";
import { addNote, transition, type IncidentActor } from "@/lib/incidents/engine";
import {
	INCIDENT_LIMITS,
	RESOLUTION_NOTE_MAX,
	isFixKind,
	isIncidentStatus,
	type EscalationPolicyView,
	type IncidentDetailView,
	type IncidentStatusFilter,
	type IncidentView,
	type OnCallMeta,
	type OnCallScheduleView,
} from "@/lib/incidents/shared";

// SHIELD: incidents and on-call — what the routes read and change. Every read
// and write names the caller's organisation and project, so an id from
// elsewhere is a 404; targets a policy names (channels, members, schedules)
// must be the organisation's (and the project's) own.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const MAX_LIST = 200;

type IncidentRow = NonNullable<Awaited<ReturnType<typeof prisma.incident.findFirst>>>;

function requireId(id: unknown, notFound: string): string {
	if (typeof id !== "string" || !ID.test(id)) throw new AlertError(notFound, 404);
	return id;
}

const severityOf = (s: string) => (isAlertSeverity(s) ? s : "warning");

export function toIncidentView(row: IncidentRow & { policy?: { name: string } | null }): IncidentView {
	return {
		id: row.id,
		title: row.title,
		service: row.service,
		severity: severityOf(row.severity),
		status: isIncidentStatus(row.status) ? row.status : "triggered",
		policyId: row.policyId,
		policyName: row.policy?.name ?? null,
		escalationLevel: row.escalationLevel,
		nextEscalationAt: iso(row.nextEscalationAt),
		alertCount: row.alertCount,
		triggeredAt: row.triggeredAt.toISOString(),
		lastAlertAt: row.lastAlertAt.toISOString(),
		acknowledgedAt: iso(row.acknowledgedAt),
		acknowledgedByEmail: row.acknowledgedByEmail,
		resolvedAt: iso(row.resolvedAt),
		resolvedByEmail: row.resolvedByEmail,
		autoResolved: row.autoResolved,
	};
}

const inProject = (scope: Pick<AlertScope, "organisationId" | "projectId">) => ({ organisationId: scope.organisationId, projectId: scope.projectId });

/** SHIELD: Command — how many incidents are open (triggered or acknowledged) in one project, per app ("" for none). */
export async function openIncidentsByService(scope: Pick<AlertScope, "organisationId" | "projectId">): Promise<Map<string, number>> {
	const grouped = await prisma.incident.groupBy({
		by: ["service"],
		where: { ...inProject(scope), status: { in: ["triggered", "acknowledged"] } },
		_count: { _all: true },
	});
	return new Map(grouped.map((g) => [g.service, g._count._all]));
}

export async function listIncidents(scope: AlertScope, status: string | null): Promise<{ items: IncidentView[]; counts: Record<string, number> }> {
	const filter = (status || "open") as IncidentStatusFilter;
	const where =
		filter === "all"
			? inProject(scope)
			: filter === "open"
				? { ...inProject(scope), status: { in: ["triggered", "acknowledged"] } }
				: isIncidentStatus(filter)
					? { ...inProject(scope), status: filter }
					: null;
	if (!where) throw new AlertError(getMessage().INCIDENT_INVALID_STATUS, 400);
	const [rows, grouped] = await Promise.all([
		prisma.incident.findMany({ where, orderBy: { triggeredAt: "desc" }, take: MAX_LIST, include: { policy: { select: { name: true } } } }),
		prisma.incident.groupBy({ by: ["status"], where: { ...inProject(scope), status: { in: ["triggered", "acknowledged"] } }, _count: { _all: true } }),
	]);
	const counts: Record<string, number> = { triggered: 0, acknowledged: 0 };
	for (const g of grouped) counts[g.status] = g._count._all;
	return { items: rows.map(toIncidentView), counts };
}

async function findIncident(scope: AlertScope, id: unknown): Promise<IncidentRow> {
	const incidentId = requireId(id, getMessage().INCIDENT_NOT_FOUND);
	const row = await prisma.incident.findFirst({ where: { id: incidentId, ...inProject(scope) } });
	if (!row) throw new AlertError(getMessage().INCIDENT_NOT_FOUND, 404);
	return row;
}

export async function incidentDetail(scope: AlertScope, id: unknown): Promise<IncidentDetailView> {
	const row = await findIncident(scope, id);
	const [policy, events, links] = await Promise.all([
		row.policyId ? prisma.escalationPolicy.findFirst({ where: { id: row.policyId, organisationId: scope.organisationId }, select: { name: true } }) : null,
		prisma.incidentEvent.findMany({ where: { incidentId: row.id, organisationId: scope.organisationId }, orderBy: { createdAt: "asc" }, take: 500 }),
		prisma.incidentAlert.findMany({ where: { incidentId: row.id, organisationId: scope.organisationId }, select: { alertEventId: true }, take: 200 }),
	]);
	const alerts = links.length
		? await prisma.alertEvent.findMany({ where: { id: { in: links.map((l) => l.alertEventId) }, organisationId: scope.organisationId }, orderBy: { firedAt: "asc" } })
		: [];
	return {
		...toIncidentView({ ...row, policy }),
		timeline: events.map((e) => ({
			id: e.id,
			type: e.type,
			actorType: e.actorType,
			actorEmail: e.actorEmail,
			message: e.message,
			detail: (e.detail && typeof e.detail === "object" && !Array.isArray(e.detail) ? e.detail : {}) as Record<string, string | number | boolean>,
			createdAt: e.createdAt.toISOString(),
		})),
		alerts: alerts.map((a) => ({ id: a.id, kind: a.kind, severity: a.severity, status: a.status, title: a.title, firedAt: a.firedAt.toISOString(), resolvedAt: iso(a.resolvedAt), link: a.link })),
		...(await memoryOf(scope, row, alerts)),
	};
}

/** SHIELD: incident memory — how it was fixed, and similar past incidents. A failed read shows neither. */
async function memoryOf(
	scope: AlertScope,
	row: IncidentRow,
	alerts: { kind: string; ruleId: string | null; attributes: unknown }[]
): Promise<Pick<IncidentDetailView, "resolution" | "similar">> {
	try {
		const { signatureOf, similarResolutions, toSimilarView } = await import("@/lib/incidents/memory");
		const [own, similar] = await Promise.all([
			prisma.incidentResolution.findFirst({ where: { incidentId: row.id, organisationId: scope.organisationId, projectId: scope.projectId }, select: { fixKind: true, note: true } }),
			similarResolutions({ organisationId: scope.organisationId, projectId: scope.projectId }, alerts.map(signatureOf), { excludeIncidentId: row.id }),
		]);
		return {
			resolution: own ? { fixKind: isFixKind(own.fixKind) ? own.fixKind : "other", note: own.note } : null,
			similar: similar.map(toSimilarView),
		};
	} catch {
		return { resolution: null, similar: [] };
	}
}

const actorOf = (scope: AlertScope): IncidentActor => ({ type: "user", userId: scope.userId, email: scope.email || null });

export async function acknowledgeIncident(scope: AlertScope, id: unknown, now = new Date()): Promise<IncidentView> {
	const row = await findIncident(scope, id);
	const updated = await transition(row, "acknowledge", actorOf(scope), now);
	return toIncidentView(updated ?? (await findIncident(scope, id)));
}

/**
 * Resolves an incident. SHIELD: incident memory — with a fix (`{ fixKind, note? }`)
 * how it was fixed is recorded for later investigations, and the note is added
 * to the timeline. Recording also works on an incident already resolved, so
 * the fix can be given after an automatic resolve.
 */
export async function resolveIncident(scope: AlertScope, id: unknown, body: unknown = null, now = new Date()): Promise<IncidentView> {
	const m = getMessage();
	const { parseResolutionInput, recordResolution } = await import("@/lib/incidents/memory");
	const parsed = parseResolutionInput(body);
	if (!parsed.ok) throw new AlertError(m.INCIDENT_RESOLUTION_INVALID(RESOLUTION_NOTE_MAX), 400);
	const row = await findIncident(scope, id);
	const updated = await transition(row, "resolve", actorOf(scope), now);
	const current = updated ?? (await findIncident(scope, id));
	if (parsed.value && current.status === "resolved") {
		if (parsed.value.note) await addNote(current, actorOf(scope), parsed.value.note);
		await recordResolution(current, parsed.value, scope.userId ?? null, now);
	}
	return toIncidentView(current);
}

export async function noteIncident(scope: AlertScope, id: unknown, body: unknown): Promise<IncidentDetailView> {
	const m = getMessage();
	const text = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).text : undefined;
	if (typeof text !== "string" || !text.trim() || text.length > INCIDENT_LIMITS.maxNoteLength) throw new AlertError(m.INCIDENT_NOTE_INVALID(INCIDENT_LIMITS.maxNoteLength), 400);
	const row = await findIncident(scope, id);
	await addNote(row, actorOf(scope), text.trim());
	return incidentDetail(scope, row.id);
}

// ------------------------------------------------------------ policies

type PolicyRow = NonNullable<Awaited<ReturnType<typeof prisma.escalationPolicy.findFirst>>>;

export function toPolicyView(row: PolicyRow): EscalationPolicyView {
	return {
		id: row.id,
		name: row.name,
		enabled: row.enabled,
		kinds: row.kinds,
		minSeverity: severityOf(row.minSeverity),
		services: row.services,
		groupBy: row.groupBy === "kind" || row.groupBy === "alert" || row.groupBy === "signature" ? row.groupBy : "service",
		groupWindowMinutes: row.groupWindowMinutes ?? null,
		autoResolve: row.autoResolve,
		levels: readLevels(row.levels),
		repeat: row.repeat,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

const inputOf = (row: PolicyRow): PolicyInput => ({ ...toPolicyView(row), levels: readLevels(row.levels) });

/** Every target a policy names belongs to this organisation (and project, for schedules). */
async function checkTargets(scope: AlertScope, input: PolicyInput) {
	const m = getMessage();
	const all = input.levels.flatMap((l) => l.targets);
	const ids = (type: string) => Array.from(new Set(all.filter((t) => t.type === type).map((t) => t.id)));
	const [channels, users, schedules] = [ids("channel"), ids("user"), ids("schedule")];
	const [c, u, s] = await Promise.all([
		channels.length ? prisma.alertChannel.count({ where: { id: { in: channels }, organisationId: scope.organisationId } }) : 0,
		users.length ? prisma.organisationUser.count({ where: { userId: { in: users }, organisationId: scope.organisationId } }) : 0,
		schedules.length ? prisma.onCallSchedule.count({ where: { id: { in: schedules }, ...inProject(scope) } }) : 0,
	]);
	if (c !== channels.length || u !== users.length || s !== schedules.length) throw new AlertError(m.INCIDENT_POLICY_UNKNOWN_TARGET, 400);
}

export async function listPolicies(scope: AlertScope): Promise<EscalationPolicyView[]> {
	const rows = await prisma.escalationPolicy.findMany({ where: inProject(scope), orderBy: { createdAt: "asc" } });
	return rows.map(toPolicyView);
}

export async function createPolicy(scope: AlertScope, body: unknown): Promise<EscalationPolicyView> {
	const [err, input] = parsePolicyInput(body);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	if ((await prisma.escalationPolicy.count({ where: inProject(scope) })) >= INCIDENT_LIMITS.maxPoliciesPerProject) {
		throw new AlertError(getMessage().INCIDENT_POLICY_LIMIT(INCIDENT_LIMITS.maxPoliciesPerProject), 409);
	}
	await checkTargets(scope, input);
	const row = await prisma.escalationPolicy.create({ data: { ...input, levels: input.levels as object[], ...inProject(scope), createdByUserId: scope.userId } });
	return toPolicyView(row);
}

async function findPolicy(scope: AlertScope, id: unknown): Promise<PolicyRow> {
	const policyId = requireId(id, getMessage().INCIDENT_POLICY_NOT_FOUND);
	const row = await prisma.escalationPolicy.findFirst({ where: { id: policyId, ...inProject(scope) } });
	if (!row) throw new AlertError(getMessage().INCIDENT_POLICY_NOT_FOUND, 404);
	return row;
}

export async function updatePolicy(scope: AlertScope, id: unknown, body: unknown): Promise<EscalationPolicyView> {
	const row = await findPolicy(scope, id);
	const [err, input] = parsePolicyInput(body, inputOf(row));
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkTargets(scope, input);
	await prisma.escalationPolicy.updateMany({ where: { id: row.id, ...inProject(scope) }, data: { ...input, levels: input.levels as object[] } });
	return toPolicyView(await findPolicy(scope, row.id));
}

export async function deletePolicy(scope: AlertScope, id: unknown): Promise<void> {
	const row = await findPolicy(scope, id);
	await prisma.escalationPolicy.deleteMany({ where: { id: row.id, ...inProject(scope) } });
}

// ----------------------------------------------------------- schedules

type ScheduleRow = NonNullable<Awaited<ReturnType<typeof prisma.onCallSchedule.findFirst>>> & {
	overrides: { id: string; userId: string; startsAt: Date; endsAt: Date; createdAt: Date }[];
};

async function emailsOf(organisationId: string, userIds: string[]): Promise<Map<string, string>> {
	if (!userIds.length) return new Map();
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId, userId: { in: Array.from(new Set(userIds)) } },
		select: { userId: true, user: { select: { email: true } } },
	});
	return new Map(rows.map((r) => [r.userId, r.user.email]));
}

function toScheduleView(row: ScheduleRow, emails: Map<string, string>, now: Date): OnCallScheduleView {
	const who = onCallAt(row, row.overrides, now);
	return {
		id: row.id,
		name: row.name,
		timeZone: row.timeZone,
		rotationStart: row.rotationStart.toISOString(),
		rotationDays: row.rotationDays,
		participants: row.participants,
		overrides: row.overrides
			.filter((o) => o.endsAt > now)
			.map((o) => ({ id: o.id, userId: o.userId, email: emails.get(o.userId) ?? null, startsAt: o.startsAt.toISOString(), endsAt: o.endsAt.toISOString() })),
		onCall: who ? { userId: who.userId, email: emails.get(who.userId) ?? null, until: iso(who.until), override: who.override } : null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

async function scheduleViews(scope: AlertScope, rows: ScheduleRow[], now: Date): Promise<OnCallScheduleView[]> {
	const emails = await emailsOf(scope.organisationId, rows.flatMap((r) => [...r.participants, ...r.overrides.map((o) => o.userId)]));
	return rows.map((r) => toScheduleView(r, emails, now));
}

const withOverrides = (now: Date) => ({ overrides: { where: { endsAt: { gt: now } }, orderBy: { startsAt: "asc" as const }, take: INCIDENT_LIMITS.maxOverridesPerSchedule } });

export async function listSchedules(scope: AlertScope, now = new Date()): Promise<OnCallScheduleView[]> {
	const rows = await prisma.onCallSchedule.findMany({ where: inProject(scope), orderBy: { createdAt: "asc" }, include: withOverrides(now) });
	return scheduleViews(scope, rows, now);
}

async function checkMembers(scope: AlertScope, userIds: string[]) {
	const unique = Array.from(new Set(userIds));
	if (!unique.length) return;
	const count = await prisma.organisationUser.count({ where: { organisationId: scope.organisationId, userId: { in: unique } } });
	if (count !== unique.length) throw new AlertError(getMessage().ONCALL_NOT_A_MEMBER, 400);
}

async function findSchedule(scope: AlertScope, id: unknown, now = new Date()): Promise<ScheduleRow> {
	const scheduleId = requireId(id, getMessage().ONCALL_SCHEDULE_NOT_FOUND);
	const row = await prisma.onCallSchedule.findFirst({ where: { id: scheduleId, ...inProject(scope) }, include: withOverrides(now) });
	if (!row) throw new AlertError(getMessage().ONCALL_SCHEDULE_NOT_FOUND, 404);
	return row;
}

export async function createSchedule(scope: AlertScope, body: unknown, now = new Date()): Promise<OnCallScheduleView> {
	const [err, input] = parseScheduleInput(body);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	if ((await prisma.onCallSchedule.count({ where: inProject(scope) })) >= INCIDENT_LIMITS.maxSchedulesPerProject) {
		throw new AlertError(getMessage().ONCALL_SCHEDULE_LIMIT(INCIDENT_LIMITS.maxSchedulesPerProject), 409);
	}
	await checkMembers(scope, input.participants);
	const row = await prisma.onCallSchedule.create({ data: { ...input, ...inProject(scope), createdByUserId: scope.userId }, include: withOverrides(now) });
	return (await scheduleViews(scope, [row], now))[0];
}

export async function updateSchedule(scope: AlertScope, id: unknown, body: unknown, now = new Date()): Promise<OnCallScheduleView> {
	const row = await findSchedule(scope, id, now);
	const existing: ScheduleInput = { name: row.name, timeZone: row.timeZone, rotationStart: row.rotationStart, rotationDays: row.rotationDays, participants: row.participants };
	const [err, input] = parseScheduleInput(body, existing);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkMembers(scope, input.participants);
	await prisma.onCallSchedule.updateMany({ where: { id: row.id, ...inProject(scope) }, data: input });
	return (await scheduleViews(scope, [await findSchedule(scope, row.id, now)], now))[0];
}

export async function deleteSchedule(scope: AlertScope, id: unknown): Promise<void> {
	const row = await findSchedule(scope, id);
	await prisma.onCallSchedule.deleteMany({ where: { id: row.id, ...inProject(scope) } });
}

export async function addOverride(scope: AlertScope, scheduleId: unknown, body: unknown, now = new Date()): Promise<OnCallScheduleView> {
	const row = await findSchedule(scope, scheduleId, now);
	const [err, input] = parseOverrideInput(body, now);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkMembers(scope, [input.userId]);
	if (row.overrides.length >= INCIDENT_LIMITS.maxOverridesPerSchedule) throw new AlertError(getMessage().ONCALL_OVERRIDE_LIMIT(INCIDENT_LIMITS.maxOverridesPerSchedule), 409);
	await prisma.onCallOverride.create({ data: { ...input, scheduleId: row.id, organisationId: scope.organisationId, createdByUserId: scope.userId } });
	return (await scheduleViews(scope, [await findSchedule(scope, row.id, now)], now))[0];
}

export async function removeOverride(scope: AlertScope, scheduleId: unknown, overrideId: unknown, now = new Date()): Promise<OnCallScheduleView> {
	const row = await findSchedule(scope, scheduleId, now);
	const id = requireId(overrideId, getMessage().ONCALL_OVERRIDE_NOT_FOUND);
	const { count } = await prisma.onCallOverride.deleteMany({ where: { id, scheduleId: row.id, organisationId: scope.organisationId } });
	if (!count) throw new AlertError(getMessage().ONCALL_OVERRIDE_NOT_FOUND, 404);
	return (await scheduleViews(scope, [await findSchedule(scope, row.id, now)], now))[0];
}

// ---------------------------------------------------------------- meta

export async function onCallMeta(scope: AlertScope): Promise<OnCallMeta> {
	const [members, channels, schedules] = await Promise.all([
		prisma.organisationUser.findMany({
			where: { organisationId: scope.organisationId },
			select: { userId: true, user: { select: { name: true, email: true } } },
			take: 500,
		}),
		prisma.alertChannel.findMany({ where: { organisationId: scope.organisationId }, select: { id: true, name: true, type: true }, orderBy: { name: "asc" } }),
		prisma.onCallSchedule.findMany({ where: inProject(scope), select: { id: true, name: true }, orderBy: { name: "asc" } }),
	]);
	return {
		canManage: scope.canManage,
		members: members.map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email })),
		channels,
		schedules,
		kinds: alertKinds().map((k) => ({ kind: k.kind, description: k.description })),
	};
}
