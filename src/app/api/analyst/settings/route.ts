import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { fairUseView } from "@/lib/billing/fair-use";
import { analystUsage } from "@/lib/platform/analyst/budget";
import { describeAnalystModel } from "@/lib/platform/analyst/model";
import { analystError, AnalystError, organisationAllows } from "@/lib/platform/analyst/scope";
import { getAnalystSettings, parseSettingsPatch, saveAnalystSettings, type StoredSettings } from "@/lib/platform/analyst/settings";
import type { AnalystLimitSource, AnalystModelView, AnalystSettingsView } from "@/lib/platform/analyst/types";
import prisma from "@/lib/prisma";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET /api/analyst/settings — the organisation's AI analyst settings, the
//   model in use (Rex's, for the caller's current environment), where its
//   limit comes from (the plan, or the organisation's own provider key) and
//   usage this month.
// PUT /api/analyst/settings — change them: enabled, severityFloor,
//   dailyTokenBudget, dailyCostBudgetUsd, hourlyRunCap (each null for no
//   cap), pseudonymise and the story pass.
//
// The settings are the organisation's, so both check the organisation role
// alone: a project role neither widens nor narrows them. The organisation is
// the caller's current one; an id in the request is not read.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function placeCaller(request: Request): Promise<{ principal: Principal; organisationId: string }> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) throw new AnalystError(m.UNAUTHORIZED_USER, 401);
	if (!principal.organisationId) throw new AnalystError(m.NO_ORGANISATION_SELECTED, 403);
	return { principal, organisationId: principal.organisationId };
}

/** The caller's current environment, when it is in their organisation: only to name the model in use. */
async function currentEnvironment(request: Request, organisationId: string): Promise<string | null> {
	const [err, tenantId] = await resolveCollectorTenant(request).catch(() => ["error", null] as [string, null]);
	if (err || !tenantId) return null;
	const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { project: { select: { organisationId: true } } } });
	return config?.project?.organisationId === organisationId ? tenantId : null;
}

/**
 * SHIELD: where the limit comes from. On Shield360's own model, the plan's
 * monthly AI allowance, with this month's use when the hosted meter can be
 * read; on the organisation's own provider key, or self-hosted, that key.
 */
async function limitSourceOf(organisationId: string, model: AnalystModelView): Promise<AnalystLimitSource> {
	if (!model.configured) return { kind: "none" };
	if (!model.managed) return { kind: "provider_key" };
	const usage = await fairUseView(organisationId).catch(() => null);
	if (!usage) return { kind: "plan", meter: null };
	const { used, allowed } = usage.platformAiTokens;
	return { kind: "plan", meter: { used, allowed, remaining: allowed === null ? null : Math.max(0, allowed - used), resetsAt: usage.resetsAt } };
}

async function view(request: Request, principal: Principal, organisationId: string, settings: StoredSettings): Promise<AnalystSettingsView> {
	const [model, usage] = await Promise.all([describeAnalystModel(await currentEnvironment(request, organisationId)), analystUsage(organisationId)]);
	const limitSource = await limitSourceOf(organisationId, model);
	const { updatedAt, ...values } = settings;
	return { ...values, canEdit: organisationAllows(principal, "analyst.settings"), model, usage, limitSource, updatedAt: updatedAt ? updatedAt.toISOString() : null };
}

async function GETHandler(request: Request) {
	try {
		const { principal, organisationId } = await placeCaller(request);
		const settings = await getAnalystSettings(organisationId);
		return Response.json({ data: await view(request, principal, organisationId, settings) }, { headers: NO_STORE });
	} catch (err) {
		return analystError(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, patch] = parseSettingsPatch(parsed.data);
	if (parseErr || !patch) return Response.json({ err: parseErr }, { status: 400 });
	try {
		const { principal, organisationId } = await placeCaller(request);
		const { before, after } = await saveAnalystSettings(organisationId, patch, principal.userId);
		const changed = (Object.keys(patch) as (keyof typeof patch)[]).filter((key) => before[key] !== after[key]);
		if (changed.length) {
			await recordAuditEvent({
				action: "analyst.settings.update",
				category: "change",
				targetType: "analyst_settings",
				targetId: organisationId,
				metadata: {
					changed,
					enabled: after.enabled,
					severityFloor: after.severityFloor,
					dailyTokenBudget: after.dailyTokenBudget,
					dailyCostBudgetUsd: after.dailyCostBudgetUsd,
					hourlyRunCap: after.hourlyRunCap,
					pseudonymise: after.pseudonymise,
				},
			});
		}
		return Response.json({ data: await view(request, principal, organisationId, after) }, { headers: NO_STORE });
	} catch (err) {
		return analystError(err);
	}
}

export const GET = withRouteAccess("analyst.read", GETHandler, { organisationWide: true });
export const PUT = withRouteAccess("analyst.settings", PUTHandler, { organisationWide: true });
