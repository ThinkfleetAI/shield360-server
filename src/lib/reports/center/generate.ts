import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { recordAuditEvent } from "@/lib/audit/route";
import type { MetricParams } from "@/lib/platform/common";
import type { ReportModel } from "@/lib/platform/governance/evidence-package/report-model";
import { reportCaller, type ReportCaller } from "@/lib/reports/ai-spend-risk/caller";
import { gatherAiSpendRiskData } from "@/lib/reports/ai-spend-risk/gather";
import { buildAiSpendRiskModel } from "@/lib/reports/ai-spend-risk/model";
import { parseReportPeriod, safeZone } from "@/lib/reports/ai-spend-risk/period";
import { ScheduleError } from "@/lib/reports/ai-spend-risk/schedule";
import { gatherCveImpactData } from "@/lib/reports/cve-impact/gather";
import { buildCveImpactModel } from "@/lib/reports/cve-impact/model";
import { buildPostureModel, gatherPostureData } from "@/lib/reports/posture/posture";
import { saveReport } from "./store";
import { REPORT_TYPE_MODULES, REPORT_TYPES, type GenerateInput, type ReportType, type ReportTypeView } from "./types";

// SHIELD: the report center — generating a report on demand for the caller's
// current environment (the config their session resolves to, checked to
// belong to their organisation: ai-spend-risk/caller.ts), never one named by
// the request. Each type needs the module it belongs to. The report is stored
// as drawn, so it can be viewed and downloaded again, and every generation is
// audited (type and scope; never the content).
//
// A monitoring provider's staff member may generate (it only reads): people
// are always pseudonymized for them, and downloads stay refused
// (lib/managed/access.ts refuses every /download path to a provider; the
// download route checks again).

export type CenterCaller = ReportCaller & {
	/** "provider:<key>" when the caller works under a monitoring provider's grant. */
	onBehalfOf: string | null;
	provider: boolean;
	canDownload: boolean;
};

export async function centerCaller(request: Request): Promise<CenterCaller> {
	const caller = await reportCaller(request);
	const { isProviderSession, providerActingFor } = await import("@/lib/managed/access");
	const [provider, onBehalfOf] = await Promise.all([isProviderSession(caller.userId).catch(() => true), providerActingFor(caller.userId).catch(() => undefined)]);
	return { ...caller, showPeople: caller.showPeople && !provider, canManage: caller.canManage && !provider, onBehalfOf: onBehalfOf ?? null, provider, canDownload: !provider };
}

/** Which types the organisation's modules include. SHIELD: managed tiers — the managed report needs a current grant instead. */
export async function availableTypes(organisationId: string): Promise<ReportTypeView[]> {
	const { holdsModule } = await import("@/lib/modules/entitlements");
	const { currentGrantTier } = await import("@/lib/managed/targets");
	return Promise.all(
		REPORT_TYPES.map(async (type) => {
			const needed = REPORT_TYPE_MODULES[type];
			if (needed === "core") return { type, available: type === "managed_monthly" ? !!(await currentGrantTier(organisationId).catch(() => null)) : true };
			return { type, available: await holdsModule(organisationId, needed, "allow").catch(() => true) };
		})
	);
}

export type BuildContext = { now: Date; params?: Partial<MetricParams>; tz?: string | null };

export type BuiltReport = { type: ReportType; scope: Record<string, unknown>; title: string; model: ReportModel; named: boolean };

/** Builds one report for the caller's environment; nothing is stored. */
export async function buildReport(caller: CenterCaller, input: GenerateInput, ctx: BuildContext): Promise<BuiltReport> {
	const m = getMessage();
	if (input.type === "ai_spend_risk") {
		const org = await prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { timezone: true } });
		const zone = safeZone(ctx.tz || org?.timezone);
		const query = new URLSearchParams({ period: input.period, ...(input.month ? { month: input.month } : {}) });
		const period = parseReportPeriod(query, zone, ctx.now);
		if (!period) throw new ScheduleError(m.AI_SPEND_RISK_PERIOD_INVALID, 400);
		const params = { ...(ctx.params ?? {}), timeLimit: { start: period.start.toISOString(), end: period.end.toISOString(), type: "CUSTOM" } } as MetricParams;
		const data = await gatherAiSpendRiskData(caller, period, { showPeople: caller.showPeople, params, now: ctx.now });
		const { model } = buildAiSpendRiskModel(data, { showPeople: caller.showPeople });
		return { type: input.type, scope: { period: period.key, start: period.start.toISOString(), end: period.end.toISOString() }, title: `${model.title}: ${period.key}`, model, named: caller.showPeople };
	}
	// SHIELD: managed tiers — the monthly managed service report, sections by the grant's tier.
	if (input.type === "managed_monthly") {
		const org = await prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { timezone: true } });
		const zone = safeZone(ctx.tz || org?.timezone);
		const query = new URLSearchParams({ period: input.period, ...(input.month ? { month: input.month } : {}) });
		const period = parseReportPeriod(query, zone, ctx.now);
		if (!period) throw new ScheduleError(m.AI_SPEND_RISK_PERIOD_INVALID, 400);
		const { gatherManagedReportData } = await import("@/lib/reports/managed/gather");
		const { buildManagedReportModel } = await import("@/lib/reports/managed/managed-report");
		const data = await gatherManagedReportData(caller, period, { now: ctx.now, params: ctx.params });
		const model = buildManagedReportModel(data);
		return { type: input.type, scope: { period: period.key, start: period.start.toISOString(), end: period.end.toISOString(), tier: data.tier }, title: `${model.title}: ${period.key}`, model, named: false };
	}
	if (input.type === "cve_impact") {
		const scope = input.advisory ? ({ kind: "advisory", advisory: input.advisory } as const) : ({ kind: "all" } as const);
		const data = await gatherCveImpactData(caller, { scope, windowDays: input.windowDays, now: ctx.now });
		const model = buildCveImpactModel(data);
		return { type: input.type, scope: { ...(input.advisory ? { advisory: input.advisory } : { all: true }), windowDays: input.windowDays }, title: model.title, model, named: false };
	}
	const data = await gatherPostureData(caller, input.windowDays, ctx.now);
	const model = buildPostureModel(data);
	return { type: input.type, scope: { windowDays: input.windowDays }, title: model.title, model, named: false };
}

/** Generates, stores and audits one report; refuses a type the organisation's modules leave out. */
export async function generateReport(caller: CenterCaller, input: GenerateInput, ctx: BuildContext): Promise<{ id: string; createdAt: string; type: ReportType; title: string }> {
	const m = getMessage();
	const types = await availableTypes(caller.organisationId);
	if (!types.find((t) => t.type === input.type)?.available) throw new ScheduleError(m.RC_TYPE_UNAVAILABLE, 403);
	const built = await buildReport(caller, input, ctx);
	const saved = await saveReport(caller, { ...built, trigger: "on_demand", generatedByUserId: caller.userId, onBehalfOf: caller.onBehalfOf }, ctx.now);
	await recordAuditEvent({
		action: "report.generate",
		category: "access",
		targetType: "generated_report",
		targetId: saved.id,
		metadata: { tenantId: caller.databaseConfigId, type: built.type, scope: built.scope, named: built.named, provider: caller.provider },
	}).catch(() => undefined);
	return { id: saved.id, createdAt: saved.createdAt.toISOString(), type: built.type, title: built.title };
}
