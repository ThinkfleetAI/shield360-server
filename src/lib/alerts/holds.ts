import prisma from "@/lib/prisma";
import { activeUntil, holdingWindow, type MaintenanceWindowLike } from "@/lib/alerts/maintenance";

// SHIELD: alert silences — what holds a notification back.
//
//   snoozed       someone snoozed the alert until a time
//   maintenance   a maintenance window covering the rule or kind is on (unless
//                 it lets critical alerts through and the alert is critical)
//   flapping      the rule's alert keeps firing and resolving
//
// A held notification is not queued at all; the alert is still recorded, and
// marked with the window or as flapping so the inbox can say why nothing was
// sent. Checked when a notification is queued (store.queueNotification) and
// again when it is sent (delivery.ts), because a notification waiting out
// quiet hours can come due inside a window or a snooze. Resolves are never
// held.

export type HoldReason = "snoozed" | "maintenance" | "flapping";
export type Hold = { reason: HoldReason; until: Date | null; windowId?: string; windowName?: string };

type WindowRow = MaintenanceWindowLike & { name: string; projectId: string };

type AlertLike = {
	id: string;
	organisationId: string;
	projectId: string | null;
	kind: string;
	severity: string;
	snoozedUntil?: Date | null;
	maintenanceWindowId?: string | null;
	flapping?: boolean;
};

type RouteLike = { ruleId?: string | null; projectId?: string | null; flapping?: boolean };

export const isSnoozed = (alert: { snoozedUntil?: Date | null }, now: Date) => !!alert.snoozedUntil && alert.snoozedUntil > now;

/** The enabled maintenance windows of these projects, in this organisation only. */
export async function loadWindows(organisationId: string, projectIds: string[]): Promise<WindowRow[]> {
	const ids = Array.from(new Set(projectIds.filter(Boolean)));
	if (!ids.length) return [];
	return (await prisma.alertMaintenanceWindow.findMany({
		where: { organisationId, projectId: { in: ids }, enabled: true },
	})) as WindowRow[];
}

/** Why a notification of `alert` through `route` is held back at `now`, or null when it is not. */
export function holdOf(alert: AlertLike, route: RouteLike, windows: WindowRow[], now: Date): Hold | null {
	if (isSnoozed(alert, now)) return { reason: "snoozed", until: alert.snoozedUntil! };
	if (route.flapping) return { reason: "flapping", until: null };
	const projectId = route.projectId ?? alert.projectId;
	if (!projectId) return null;
	const window = holdingWindow(
		windows.filter((w) => w.projectId === projectId),
		{ ruleId: route.ruleId ?? null, kind: alert.kind, severity: alert.severity },
		now
	);
	return window ? { reason: "maintenance", until: activeUntil(window, now), windowId: window.id, windowName: window.name } : null;
}

/**
 * The routes a fire or escalation of `alert` may go through now. Marks the
 * alert with the window, or as flapping, when that held a route back.
 */
export async function applyHolds<R extends RouteLike>(alert: AlertLike, routes: R[], now: Date): Promise<R[]> {
	if (!routes.length) return routes;
	const windows = isSnoozed(alert, now) ? [] : await loadWindows(alert.organisationId, routes.map((r) => r.projectId ?? alert.projectId ?? ""));
	const kept: R[] = [];
	let windowId: string | null = null;
	let flapped = false;
	for (const route of routes) {
		const hold = holdOf(alert, route, windows, now);
		if (!hold) kept.push(route);
		else if (hold.reason === "maintenance") windowId = windowId || hold.windowId || null;
		else if (hold.reason === "flapping") flapped = true;
	}
	const mark = {
		...(windowId && alert.maintenanceWindowId !== windowId ? { maintenanceWindowId: windowId } : {}),
		...(flapped && !alert.flapping ? { flapping: true } : {}),
	};
	if (Object.keys(mark).length) await prisma.alertEvent.update({ where: { id: alert.id }, data: mark });
	return kept;
}

/** Remembers windows and rule projects for one delivery run. */
export function deliveryHoldChecker() {
	const windowsByProject = new Map<string, WindowRow[]>();
	const ruleProjects = new Map<string, string | null>();
	return async (alert: AlertLike, ruleId: string | null, now: Date): Promise<Hold | null> => {
		if (isSnoozed(alert, now)) return { reason: "snoozed", until: alert.snoozedUntil! };
		let projectId = alert.projectId;
		if (ruleId) {
			if (!ruleProjects.has(ruleId)) {
				const rule = await prisma.alertRule.findFirst({ where: { id: ruleId, organisationId: alert.organisationId }, select: { projectId: true } });
				ruleProjects.set(ruleId, rule?.projectId ?? null);
			}
			projectId = ruleProjects.get(ruleId) ?? projectId;
		}
		if (!projectId) return null;
		const key = `${alert.organisationId}|${projectId}`;
		if (!windowsByProject.has(key)) windowsByProject.set(key, await loadWindows(alert.organisationId, [projectId]));
		return holdOf(alert, { ruleId, projectId }, windowsByProject.get(key)!, now);
	};
}
