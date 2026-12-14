import prisma from "@/lib/prisma";
import { toFindingViewFor } from "../findings";
import type { AnalystScope } from "../scope";
import { INVESTIGATION_REASONS, INVESTIGATION_STATUSES, type InvestigationReason, type InvestigationStatus, type InvestigationView } from "../types";

// What the alerts inbox shows of each alert's investigation. Only alerts the
// caller's inbox shows — their organisation, in their project or
// organisation-wide — are answered; any other id is left out.

export const MAX_ALERT_IDS = 100;

const isStatus = (v: string): v is InvestigationStatus => (INVESTIGATION_STATUSES as readonly string[]).includes(v);
const isReason = (v: string | null): v is InvestigationReason => !!v && (INVESTIGATION_REASONS as readonly string[]).includes(v);

export async function investigationsForAlerts(scope: Pick<AnalystScope, "organisationId" | "projectId" | "canSeePeople">, alertIds: string[]): Promise<InvestigationView[]> {
	if (!alertIds.length) return [];
	const alerts = await prisma.alertEvent.findMany({
		where: { id: { in: alertIds }, organisationId: scope.organisationId, OR: [{ projectId: scope.projectId }, { projectId: null }] },
		select: { id: true },
	});
	const visible = alerts.map((a) => a.id);
	if (!visible.length) return [];
	const investigations = await prisma.analystInvestigation.findMany({
		where: { alertEventId: { in: visible }, organisationId: scope.organisationId },
	});
	const findingIds = investigations.map((i) => i.findingId).filter((id): id is string => !!id);
	const findings = findingIds.length
		? await prisma.analystFinding.findMany({ where: { id: { in: findingIds }, organisationId: scope.organisationId } })
		: [];
	const byAlert = new Map(investigations.map((i) => [i.alertEventId, i]));
	const findingById = new Map(findings.map((f) => [f.id, f]));
	return visible.map((alertId) => {
		const inv = byAlert.get(alertId);
		if (!inv) return { alertId, status: "none", reason: null, trigger: null, queuedAt: null, finishedAt: null, finding: null };
		const finding = inv.findingId ? findingById.get(inv.findingId) : undefined;
		return {
			alertId,
			status: isStatus(inv.status) ? inv.status : "pending",
			reason: isReason(inv.reason) ? inv.reason : null,
			trigger: inv.trigger === "manual" ? "manual" : "auto",
			queuedAt: inv.queuedAt.toISOString(),
			finishedAt: inv.finishedAt ? inv.finishedAt.toISOString() : null,
			finding: finding ? toFindingViewFor(finding, scope.canSeePeople) : null,
		};
	});
}

/** `alertIds` from a query string: comma-separated ids, at most MAX_ALERT_IDS. Null when malformed. */
export function parseAlertIds(raw: string | null): string[] | null {
	if (!raw) return [];
	const ids = raw.split(",").map((s) => s.trim()).filter(Boolean);
	if (ids.length > MAX_ALERT_IDS || ids.some((id) => !/^[A-Za-z0-9_-]{1,64}$/.test(id))) return null;
	return Array.from(new Set(ids));
}
