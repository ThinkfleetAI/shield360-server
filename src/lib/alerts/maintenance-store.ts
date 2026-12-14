import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import {
	MAX_WINDOWS_PER_PROJECT,
	activeUntil,
	nextStart,
	parseWindowInput,
	type MaintenanceScope,
	type MaintenanceSchedule,
	type MaintenanceWindowInput,
} from "@/lib/alerts/maintenance";
import type { MaintenanceWindowView } from "@/lib/alerts/silences-shared";

// SHIELD: maintenance windows, kept per project. Every read and write names
// the caller's organisation and project, so an id from elsewhere is a 404.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

type WindowRow = NonNullable<Awaited<ReturnType<typeof prisma.alertMaintenanceWindow.findFirst>>>;

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

export function toWindowView(row: WindowRow, now = new Date()): MaintenanceWindowView {
	const until = activeUntil(row, now);
	return {
		id: row.id,
		name: row.name,
		reason: row.reason,
		enabled: row.enabled,
		schedule: row.schedule === "weekly" ? "weekly" : "once",
		startsAt: iso(row.startsAt),
		endsAt: iso(row.endsAt),
		weekdays: row.weekdays,
		startTime: row.startTime,
		endTime: row.endTime,
		timeZone: row.timeZone,
		scope: (["project", "rules", "kinds"].includes(row.scope) ? row.scope : "project") as MaintenanceScope,
		ruleIds: row.ruleIds,
		kinds: row.kinds,
		notifyCritical: row.notifyCritical,
		createdByEmail: row.createdByEmail,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		active: !!until,
		activeUntil: iso(until),
		nextStart: iso(nextStart(row, now)),
	};
}

const windowWhere = (scope: AlertScope, id: string) => ({ id, organisationId: scope.organisationId, projectId: scope.projectId });

function requireId(id: unknown): string {
	if (typeof id !== "string" || !ID.test(id)) throw new AlertError(getMessage().ALERT_MAINTENANCE_NOT_FOUND, 404);
	return id;
}

/** Rules a window names must be this project's. */
async function checkRules(scope: AlertScope, ruleIds: string[]) {
	if (!ruleIds.length) return;
	const found = await prisma.alertRule.count({ where: { id: { in: ruleIds }, organisationId: scope.organisationId, projectId: scope.projectId } });
	if (found !== ruleIds.length) throw new AlertError(getMessage().ALERT_MAINTENANCE_UNKNOWN_RULE, 400);
}

const inputOf = (row: WindowRow): MaintenanceWindowInput => ({
	name: row.name,
	reason: row.reason,
	enabled: row.enabled,
	schedule: row.schedule as MaintenanceSchedule,
	startsAt: row.startsAt,
	endsAt: row.endsAt,
	weekdays: row.weekdays,
	startTime: row.startTime,
	endTime: row.endTime,
	timeZone: row.timeZone,
	scope: row.scope as MaintenanceScope,
	ruleIds: row.ruleIds,
	kinds: row.kinds,
	notifyCritical: row.notifyCritical,
});

export async function listWindows(scope: AlertScope, now = new Date()): Promise<MaintenanceWindowView[]> {
	const rows = await prisma.alertMaintenanceWindow.findMany({
		where: { organisationId: scope.organisationId, projectId: scope.projectId },
		orderBy: [{ createdAt: "desc" }],
		take: MAX_WINDOWS_PER_PROJECT,
	});
	return rows.map((row) => toWindowView(row, now));
}

export async function createWindow(scope: AlertScope, body: unknown, now = new Date()): Promise<MaintenanceWindowView> {
	const m = getMessage();
	const [err, input] = parseWindowInput(body, undefined, now);
	if (err || !input) throw new AlertError(err || m.ALERT_INVALID_BODY, 400);
	await checkRules(scope, input.ruleIds);
	const count = await prisma.alertMaintenanceWindow.count({ where: { organisationId: scope.organisationId, projectId: scope.projectId } });
	if (count >= MAX_WINDOWS_PER_PROJECT) throw new AlertError(m.ALERT_MAINTENANCE_TOO_MANY(MAX_WINDOWS_PER_PROJECT), 400);
	const row = await prisma.alertMaintenanceWindow.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			...input,
			createdByUserId: scope.userId,
			createdByEmail: scope.email || null,
		},
	});
	return toWindowView(row, now);
}

export async function updateWindow(scope: AlertScope, rawId: unknown, body: unknown, now = new Date()): Promise<MaintenanceWindowView> {
	const m = getMessage();
	const id = requireId(rawId);
	const existing = await prisma.alertMaintenanceWindow.findFirst({ where: windowWhere(scope, id) });
	if (!existing) throw new AlertError(m.ALERT_MAINTENANCE_NOT_FOUND, 404);
	const [err, input] = parseWindowInput(body, inputOf(existing), now);
	if (err || !input) throw new AlertError(err || m.ALERT_INVALID_BODY, 400);
	await checkRules(scope, input.ruleIds);
	const { count } = await prisma.alertMaintenanceWindow.updateMany({ where: windowWhere(scope, id), data: input });
	if (!count) throw new AlertError(m.ALERT_MAINTENANCE_NOT_FOUND, 404);
	const row = await prisma.alertMaintenanceWindow.findFirst({ where: windowWhere(scope, id) });
	return toWindowView(row!, now);
}

export async function deleteWindow(scope: AlertScope, rawId: unknown): Promise<void> {
	const id = requireId(rawId);
	const { count } = await prisma.alertMaintenanceWindow.deleteMany({ where: windowWhere(scope, id) });
	if (!count) throw new AlertError(getMessage().ALERT_MAINTENANCE_NOT_FOUND, 404);
}
