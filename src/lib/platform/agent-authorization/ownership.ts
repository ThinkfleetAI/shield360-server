import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { consoleLog } from "@/utils/log";
import { scopeOf } from "./alerts";
import { activeOwnerIds, organisationOfTenant } from "./members";
import { AuthorizationError, assertOwnerIsMember } from "./profiles";
import { agentAuthorizationHref } from "./types";

// SHIELD: agent identity coverage — orphaned owners.
//
// An enrolled agent's owner is the person accountable for it. When they stop
// being an active member of the organisation (removed, deactivated or
// deprovisioned by SCIM) the agent keeps every grant it held but nobody
// answers for it: it is orphaned. That is flagged on the screens and in the
// evidence, raises agent_authorization.owner_orphaned once per owner it was
// orphaned from, and is resolved by reassigning the agent to a current member.
//
// The alert is raised when the member is removed (onMemberLeftOrganisation,
// called by every removal path) and, as a backstop for anything that changed
// membership another way, by the daily job (runAgentOrphanedOwnerAlerts).
// A conditional update records the owner alerted for, so of two runs at once
// only one raises it. The alert names the agent only: never the owner.

export type AlertDeps = { emit: typeof emitAlertEvent };
const liveDeps: AlertDeps = { emit: emitAlertEvent };

export const MAX_ORPHAN_ALERTS_PER_RUN = 200;

type Scope = { databaseConfigId?: { in: string[] }; ownerUserId?: string };

/** Raises the alert for live, enrolled agents in `scope` whose owner is no longer an active member. */
async function raiseOrphanedOwnerAlerts(scope: Scope, deps: AlertDeps): Promise<{ orphaned: number; alerts: number; failed: number }> {
	const m = getMessage();
	const rows = await prisma.agentAuthorizationProfile.findMany({
		where: { killedAt: null, agent: { revokedAt: null }, ...scope },
		select: { id: true, agentId: true, databaseConfigId: true, ownerUserId: true, orphanAlertedOwnerId: true, agent: { select: { name: true } } },
		take: 5000,
	});
	// Each environment's organisation and project, and each organisation's active owners, read once.
	const scopes = new Map<string, Awaited<ReturnType<typeof scopeOf>>>();
	for (const id of Array.from(new Set(rows.map((r) => r.databaseConfigId)))) scopes.set(id, await scopeOf(id));
	const active = new Map<string, Set<string>>();
	for (const organisationId of Array.from(new Set(Array.from(scopes.values()).flatMap((s) => (s ? [s.organisationId] : []))))) {
		const owners = rows.filter((r) => scopes.get(r.databaseConfigId)?.organisationId === organisationId).map((r) => r.ownerUserId);
		active.set(organisationId, await activeOwnerIds(organisationId, owners));
	}
	// SHIELD: product modules — Security's alerts skip organisations without it.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	let orphaned = 0;
	let alerts = 0;
	let failed = 0;
	for (const row of rows) {
		const where = scopes.get(row.databaseConfigId);
		// No organisation: nobody to tell and nothing to compare with.
		if (!where || active.get(where.organisationId)?.has(row.ownerUserId)) continue;
		orphaned += 1;
		if (row.orphanAlertedOwnerId === row.ownerUserId || alerts >= MAX_ORPHAN_ALERTS_PER_RUN) continue;
		if (!(await gate.allows(where.organisationId))) continue;
		try {
			const { count } = await prisma.agentAuthorizationProfile.updateMany({
				where: { id: row.id, ownerUserId: row.ownerUserId, orphanAlertedOwnerId: row.orphanAlertedOwnerId },
				data: { orphanAlertedOwnerId: row.ownerUserId },
			});
			if (count !== 1) continue;
			await deps.emit({
				...where,
				databaseConfigId: row.databaseConfigId,
				kind: "agent_authorization.owner_orphaned",
				severity: "warning",
				title: m.AGENT_AUTHZ_ALERT_ORPHANED_TITLE(alertSafeName(row.agent?.name ?? "")),
				body: m.AGENT_AUTHZ_ALERT_ORPHANED_BODY,
				link: agentAuthorizationHref(row.agentId),
				dedupeKey: `agent-authz:orphaned:${row.agentId}:${row.ownerUserId}`,
			});
			alerts += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`Agent orphaned owner alert failed for ${row.agentId}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		}
	}
	return { orphaned, alerts, failed };
}

/** The daily pass over every environment. Run by the control history job. */
export function runAgentOrphanedOwnerAlerts(deps: AlertDeps = liveDeps) {
	return raiseOrphanedOwnerAlerts({}, deps);
}

/**
 * Called when a member leaves an organisation, whichever way: raises the alert
 * for the agents they owned there. Never throws; the daily pass catches what
 * this misses.
 */
export async function onMemberLeftOrganisation(organisationId: string, userId: string, deps: AlertDeps = liveDeps): Promise<void> {
	try {
		if (!organisationId || !userId) return;
		const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
		if (!configs.length) return;
		await raiseOrphanedOwnerAlerts({ databaseConfigId: { in: configs.map((c) => c.id) }, ownerUserId: userId }, deps);
	} catch (err) {
		consoleLog(`Orphaned agent check after a member left failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	}
}

// ---------------------------------------------------------------- reassigning

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export function parseOwnerInput(body: unknown): { ownerUserId: string } {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AuthorizationError(m.MALFORMED_INPUTS);
	const ownerUserId = (body as Record<string, unknown>).ownerUserId;
	if (typeof ownerUserId !== "string" || !ID.test(ownerUserId.trim())) throw new AuthorizationError(m.AGENT_AUTHZ_OWNER_REQUIRED);
	return { ownerUserId: ownerUserId.trim() };
}

/**
 * Hands an enrolled agent to another active member of its organisation. Its
 * grants and policy stay as they are; the orphan alert can be raised again
 * should the new owner leave. Returns the owner it had.
 */
export async function reassignOwner(tenantId: string, agentId: string, ownerUserId: string, userId: string): Promise<{ previousOwnerUserId: string; wasOrphaned: boolean }> {
	const m = getMessage();
	const agent = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId }, select: { id: true } });
	if (!agent) throw new AuthorizationError(m.AGENT_AUTHZ_AGENT_NOT_FOUND, 404);
	const profile = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId }, select: { id: true, ownerUserId: true } });
	if (!profile) throw new AuthorizationError(m.AGENT_AUTHZ_NOT_ENROLLED, 409);
	await assertOwnerIsMember(tenantId, ownerUserId);
	const wasOrphaned = !(await activeOwnerIds(await organisationOfTenant(tenantId), [profile.ownerUserId])).has(profile.ownerUserId);
	await prisma.agentAuthorizationProfile.updateMany({
		where: { id: profile.id, databaseConfigId: tenantId },
		data: { ownerUserId, orphanAlertedOwnerId: null, updatedByUserId: userId },
	});
	return { previousOwnerUserId: profile.ownerUserId, wasOrphaned };
}
