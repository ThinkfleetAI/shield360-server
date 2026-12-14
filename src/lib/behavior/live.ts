import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { liveTenantIO } from "@/lib/behavior/clickhouse";
import type { ChangeEvent } from "@/lib/behavior/correlate";
import type { BehaviorDeps, BehaviorTenant } from "@/lib/behavior/run";
import { applyFindingPlan, markAlerted, settingsByOrganisation, storedFindings } from "@/lib/behavior/store";

// SHIELD: behavior engine — the live dependencies of the scheduled run.

const CHANGE_LIMIT = 50;
/** Flag version changes worth blaming: what serves differently afterwards. */
const FLAG_CHANGES = ["created", "updated", "enabled", "disabled", "archived", "restored", "reverted"];

async function tenants(): Promise<BehaviorTenant[]> {
	const rows = await prisma.databaseConfig.findMany({
		where: { projectId: { not: null } },
		select: { id: true, projectId: true, project: { select: { organisationId: true } } },
	});
	return rows.map((r) => ({ id: r.id, projectId: r.projectId ?? "", organisationId: r.project?.organisationId ?? "" })).filter((t) => t.projectId && t.organisationId);
}

/**
 * Flag changes and settings changes of the environment. Labels are a flag's
 * key and what changed, or an audit action: never who made it or a value.
 */
export async function changes(tenant: BehaviorTenant, since: Date, until: Date): Promise<ChangeEvent[]> {
	const [flags, audits] = await Promise.all([
		prisma.featureFlagVersion.findMany({
			where: { flag: { databaseConfigId: tenant.id }, createdAt: { gte: since, lt: until }, change: { in: FLAG_CHANGES } },
			select: { change: true, createdAt: true, flag: { select: { key: true, appName: true } } },
			orderBy: { createdAt: "desc" },
			take: CHANGE_LIMIT,
		}),
		prisma.auditEvent.findMany({
			where: { organisationId: tenant.organisationId, databaseConfigId: tenant.id, category: "change", outcome: "success", createdAt: { gte: since, lt: until } },
			select: { action: true, createdAt: true, targetType: true, targetId: true },
			orderBy: { createdAt: "desc" },
			take: CHANGE_LIMIT,
		}),
	]);
	const out: ChangeEvent[] = flags.map((f) => ({ kind: "flag", label: `${f.flag.key} ${f.change}`, at: f.createdAt.getTime(), entity: f.flag.appName || null }));
	for (const a of audits) {
		// The engine's own triage and flag edits (already counted above) are not configuration changes.
		if (a.action.startsWith("behavior.") || /flag/i.test(a.action)) continue;
		// A change made to one app (runtime protection, AI security per app) names it, so it is never blamed for another app.
		const entity = a.targetType === "app" && a.targetId ? a.targetId : null;
		out.push({ kind: "config", label: a.action.slice(0, 80), at: a.createdAt.getTime(), entity });
	}
	return out;
}

async function allowsModule(organisationId: string, module: "observability" | "security"): Promise<boolean> {
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	return moduleJobGate(module).allows(organisationId);
}

export const liveBehaviorDeps: BehaviorDeps = {
	tenants,
	settings: settingsByOrganisation,
	allowsModule,
	io: (tenantId, signal) => liveTenantIO(tenantId, signal),
	changes,
	stored: storedFindings,
	apply: applyFindingPlan,
	markAlerted,
	emit: emitAlertEvent,
	clock: () => Date.now(),
};
