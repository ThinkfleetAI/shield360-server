import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import {
	type CollectorPolicy,
	DEFAULT_COLLECTOR_POLICY,
	failClosedApplies,
	getCollectorPolicy,
	levelsOf,
	parseCollectorPolicy,
	updateCollectorPolicy,
} from "@/lib/platform/collector/policy";
import { resetCollectionLookupCache } from "@/lib/platform/collector/overrides";
import { stableJson } from "@/lib/platform/collector/ai-guard";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { requireRouteAccess } from "@/lib/access/route-access";
import {
	effectiveEnforcementPolicy,
	getEnvironmentOverrides,
	organisationIdOfConfig,
	saveEnvironmentOverrides,
} from "@/lib/platform/collector/enforcement-store";
import { legacyChangeOverrides, legacyEnforcementOf, withEnforcement } from "@/lib/platform/collector/enforcement-settings";
import asaw from "@/utils/asaw";
// SHIELD: change control — freeze, change comment and approval.
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";

export const dynamic = "force-dynamic";

// Collector policy for the signed-in user's current database config.
// Collectors read their own copy from /api/collector/device/policy with their
// collector token; nothing a machine holds can change what machines collect.
//
// SHIELD: central policy. The enforcement settings (sensitive data, AI tools,
// coding agents) are the organisation's, edited in Compliance -> Policies
// (/api/compliance/enforcement-policy). This route still reads them, as each
// environment's effective policy, and an older client that changes one here
// changes this environment's override of it — which also needs Manage agent
// policies. A setting a client does not send keeps what applies.

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	const [err, policy] = await asaw(getCollectorPolicy(session.databaseConfigId));
	if (err || !policy) {
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
	return Response.json(policy);
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const [parseErr, policy] = parseCollectorPolicy(body);
	if (parseErr || !policy) {
		return Response.json({ err: parseErr }, { status: 400 });
	}

	// SHIELD: the levels before the change, so the record says what moved.
	const [, before] = await asaw(getCollectorPolicy(session.databaseConfigId));
	// A client that predates content capture does not send it; that keeps the
	// organisation's setting rather than resetting it to the default.
	if ((body as Record<string, unknown>).contentCapture === undefined && before?.contentCapture) {
		policy.contentCapture = before.contentCapture;
	}
	// SHIELD: central policy — whether this environment is in an organisation.
	const [orgErr, organisationId] = await asaw(organisationIdOfConfig(session.databaseConfigId));
	if (orgErr) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	// SHIELD: the same for every enforcement setting (the Settings page now
	// sends only collection levels).
	const sent = body as Record<string, unknown>;
	if (before) {
		// SHIELD: AI software inventory — a client that predates it keeps what is saved.
		if (sent.aiSoftware === undefined) policy.aiSoftware = before.aiSoftware;
		if (sent.agentGuard === undefined) policy.agentGuard = before.agentGuard;
		if (sent.agentGuardFiles === undefined) policy.agentGuardFiles = before.agentGuardFiles;
		if (sent.guardFailClosed === undefined) policy.guardFailClosed = before.guardFailClosed;
		if (sent.editPolicy === undefined && before.editPolicy) policy.editPolicy = before.editPolicy;
		if (sent.injectionMode === undefined) policy.injectionMode = before.injectionMode;
		if (sent.gatewayInjectionMode === undefined) policy.gatewayInjectionMode = before.gatewayInjectionMode;
		if (sent.injectionLlmCheck === undefined) policy.injectionLlmCheck = before.injectionLlmCheck;
		// SHIELD: and for the browser extension's AI enforcement settings.
		if (sent.aiGuard === undefined && before.aiGuard) policy.aiGuard = before.aiGuard;
		if (sent.aiGuardKinds === undefined && before.aiGuardKinds) policy.aiGuardKinds = before.aiGuardKinds;
		if (sent.aiTools === undefined && before.aiTools) policy.aiTools = before.aiTools;
		if (sent.aiWarnOverride === undefined && typeof before.aiWarnOverride === "boolean") policy.aiWarnOverride = before.aiWarnOverride;
		// Failing closed is sent against the levels that now apply. In an
		// organisation the effective policy decides whether it applies (any
		// channel blocking any kind), so the value is taken as sent.
		if (sent.guardFailClosed !== undefined) {
			policy.guardFailClosed = (organisationId ? true : failClosedApplies(policy.agentGuard, policy.aiGuard)) && sent.guardFailClosed === true;
		}
	}
	// SHIELD: central policy. In an organisation, an enforcement change made
	// here becomes this environment's override, and needs the permission that
	// Compliance -> Policies needs. An environment in no organisation keeps its
	// settings in its own row, as before.
	if (organisationId && before && legacyEnforcementOf(before) !== legacyEnforcementOf(policy)) {
		const refused = await requireRouteAccess("policies.manage", request);
		if (refused) return refused;
		// SHIELD: change control — a freeze stops it and a required comment must
		// be sent; a change that needs approval is made in Compliance -> Policies,
		// where it can wait for one.
		const [stopped, change] = await checkChange(organisationId, session.userId, sent[CHANGE_COMMENT_FIELD]);
		if (stopped) return stopped;
		if (change.control.requireApproval) return Response.json({ err: m.CHANGE_APPROVAL_USE_POLICIES, code: "approval_required" }, { status: 409 });
		const [overrideErr] = await asaw(
			(async () => {
				const [{ settings: current }, { overrides }] = await Promise.all([
					effectiveEnforcementPolicy(session.databaseConfigId),
					getEnvironmentOverrides(session.databaseConfigId),
				]);
				const patch = legacyChangeOverrides(before, policy, current);
				await saveEnvironmentOverrides(organisationId, session.databaseConfigId, { ...overrides, ...patch }, session.userId, { source: "legacy", comment: change.comment });
			})()
		);
		if (overrideErr) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
	if (organisationId) {
		// The row's enforcement columns mirror what applies.
		const [viewErr, effective] = await asaw(effectiveEnforcementPolicy(session.databaseConfigId));
		if (viewErr || !effective) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
		Object.assign(policy, withEnforcement(policy, effective.view));
	}
	const [err, saved] = await asaw(
		updateCollectorPolicy(session.databaseConfigId, policy, session.userId)
	);
	if (err || !saved) {
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
	// SHIELD: central policy — answer with what applies, new fields included.
	if (organisationId) Object.assign(saved, { proxyGuard: policy.proxyGuard, proxyGuardKinds: policy.proxyGuardKinds, agentGuardKinds: policy.agentGuardKinds });
	// People narrowed below the organisation are clamped to its new level on
	// the next read; ingest on this pod reads it now rather than in 30s.
	resetCollectionLookupCache(session.databaseConfigId);
	const from = before ? levelsOf(before) : undefined;
	const to = levelsOf(saved);
	if (!from || JSON.stringify(from) !== JSON.stringify(to)) {
		await recordAuditEvent({
			action: "collector.policy.collection_levels.update",
			category: "change",
			targetType: "collector_policy",
			targetId: session.databaseConfigId,
			metadata: { tenantId: session.databaseConfigId, before: from, after: to },
		}).catch(() => undefined);
	}
	// SHIELD: prompt-injection settings decide what is stopped and whether
	// content goes to a model provider, so a change to them is on the record.
	if (
		before &&
		(before.injectionMode !== saved.injectionMode ||
			before.gatewayInjectionMode !== saved.gatewayInjectionMode ||
			before.injectionLlmCheck !== saved.injectionLlmCheck)
	) {
		await recordAuditEvent({
			action: "collector.policy.injection.update",
			category: "change",
			targetType: "collector_policy",
			targetId: session.databaseConfigId,
			metadata: {
				tenantId: session.databaseConfigId,
				before: { injectionMode: before.injectionMode, gatewayInjectionMode: before.gatewayInjectionMode, injectionLlmCheck: before.injectionLlmCheck },
				after: { injectionMode: saved.injectionMode, gatewayInjectionMode: saved.gatewayInjectionMode, injectionLlmCheck: saved.injectionLlmCheck },
			},
		}).catch(() => undefined);
	}
	// SHIELD: what people may send to AI tools, and which tools they may open,
	// is enforcement policy, so a change to it is on the record.
	if (before) {
		const from = aiEnforcementOf(before);
		const to = aiEnforcementOf(saved);
		if (JSON.stringify(from) !== JSON.stringify(to)) {
			await recordAuditEvent({
				action: "collector.policy.ai_guard.update",
				category: "change",
				targetType: "collector_policy",
				targetId: session.databaseConfigId,
				metadata: { tenantId: session.databaseConfigId, before: from, after: to },
			}).catch(() => undefined);
		}
	}
	return Response.json(saved);
}

/** SHIELD: the AI enforcement settings, with maps in a stable key order so an unchanged map compares equal. */
function aiEnforcementOf(policy: Partial<CollectorPolicy>) {
	return {
		aiGuard: policy.aiGuard ?? DEFAULT_COLLECTOR_POLICY.aiGuard,
		aiGuardKinds: JSON.parse(stableJson(policy.aiGuardKinds ?? {})) as CollectorPolicy["aiGuardKinds"],
		aiTools: JSON.parse(stableJson(policy.aiTools ?? {})) as CollectorPolicy["aiTools"],
		aiWarnOverride: policy.aiWarnOverride ?? DEFAULT_COLLECTOR_POLICY.aiWarnOverride,
	};
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const PUT = withAudit(
	withCurrentOrganisationPermission("collector.policy", PUTHandler)
);
