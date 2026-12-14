import { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import { ManagedError } from "@/lib/managed/grants";
import { managedProvider } from "@/lib/managed/providers";
import { checkPlaybookScope, PLAYBOOK_KIND, PLAYBOOK_TEMPLATES, requestExpiry, type PlaybookInput, type PlaybookTemplate, type PlaybookTriggerInput } from "@/lib/managed/actions-policy";
import { ACTION_RUNNING, ACTION_SELECT, auditParams, ownEnvironment, rowOf, runClaimed, type ActionRow, type ProviderAuthor } from "@/lib/managed/actions";
import { currentGrantTier } from "@/lib/managed/targets";
import { tierMayRunPlaybooks } from "@/lib/managed/tiers";
import { consoleLog } from "@/utils/log";

// SHIELD: managed tiers — playbooks a Guard+ organisation pre-approves.
//
// The organisation names an action its provider may take in one environment
// without asking each time, and its limits: the longest it may stay (it is
// undone on its own then), the routes or apps it may touch, KEV advisories
// only for virtual patches. The provider triggers it; the action runs at once
// as the admin who pre-approved it, through the same executors as an approved
// request, and the organisation is alerted. Revocable at any time; useless
// once the grant ends or is no longer Guard+.

const db = async () => (await import("@/lib/prisma")).default;

export type PlaybookRow = {
	id: string;
	databaseConfigId: string;
	providerName: string;
	template: PlaybookTemplate;
	name: string;
	maxDurationMinutes: number | null;
	routes: string[];
	apps: string[];
	layer: string | null;
	status: "active" | "revoked";
	approvedAt: string;
	revokedAt: string | null;
	lastTriggeredAt: string | null;
};

const SELECT = {
	id: true,
	organisationId: true,
	databaseConfigId: true,
	providerKey: true,
	template: true,
	name: true,
	maxDurationMinutes: true,
	routes: true,
	apps: true,
	layer: true,
	approvedByUserId: true,
	revokedAt: true,
	lastTriggeredAt: true,
	createdAt: true,
} as const;

type Stored = Prisma.ManagedPlaybookGetPayload<{ select: typeof SELECT }>;

function rowOfPlaybook(p: Stored): PlaybookRow {
	return {
		id: p.id,
		databaseConfigId: p.databaseConfigId,
		providerName: managedProvider(p.providerKey)?.name ?? p.providerKey,
		template: p.template as PlaybookTemplate,
		name: p.name,
		maxDurationMinutes: p.maxDurationMinutes,
		routes: p.routes,
		apps: p.apps,
		layer: p.layer,
		status: p.revokedAt ? "revoked" : "active",
		approvedAt: p.createdAt.toISOString(),
		revokedAt: p.revokedAt?.toISOString() ?? null,
		lastTriggeredAt: p.lastTriggeredAt?.toISOString() ?? null,
	};
}

export async function listPlaybooks(organisationId: string): Promise<PlaybookRow[]> {
	const prisma = await db();
	const rows = await prisma.managedPlaybook.findMany({ where: { organisationId }, orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { createdAt: "desc" }], take: 100, select: SELECT });
	return rows.map(rowOfPlaybook);
}

/** Pre-approves a playbook for the current Guard+ provider, in one of the organisation's environments. */
export async function createPlaybook(organisationId: string, userId: string, input: PlaybookInput, now = new Date()): Promise<PlaybookRow> {
	const m = getMessage();
	const grant = await currentGrantTier(organisationId, now);
	if (!grant || !tierMayRunPlaybooks(grant.tier)) throw new ManagedError(m.MANAGED_PLAYBOOK_TIER_REQUIRED, 409);
	await ownEnvironment(organisationId, input.databaseConfigId);
	const prisma = await db();
	const created = await prisma.managedPlaybook.create({
		data: {
			organisationId,
			databaseConfigId: input.databaseConfigId,
			providerKey: grant.providerKey,
			template: input.template,
			name: input.name,
			maxDurationMinutes: input.maxDurationMinutes,
			routes: input.routes,
			apps: input.apps,
			layer: input.layer,
			approvedByUserId: userId,
		},
		select: SELECT,
	});
	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({
		action: "managed.playbook.create",
		category: "change",
		targetType: "managed_playbook",
		targetId: created.id,
		metadata: { tenantId: input.databaseConfigId, template: input.template, maxDurationMinutes: input.maxDurationMinutes, routes: input.routes.length, apps: input.apps.length, layer: input.layer, provider: grant.providerKey },
	}).catch(() => undefined);
	return rowOfPlaybook(created);
}

/** Revokes a playbook now. What it already did stays, each with its own undo. */
export async function revokePlaybook(organisationId: string, id: string, userId: string, now = new Date()): Promise<PlaybookRow> {
	const m = getMessage();
	const prisma = await db();
	const updated = await prisma.managedPlaybook.updateMany({ where: { id, organisationId, revokedAt: null }, data: { revokedAt: now, revokedByUserId: userId } });
	const row = await prisma.managedPlaybook.findFirst({ where: { id, organisationId }, select: SELECT });
	if (!row) throw new ManagedError(m.MANAGED_PLAYBOOK_NOT_FOUND, 404);
	if (!updated.count) throw new ManagedError(m.MANAGED_PLAYBOOK_REVOKED, 409);
	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({ action: "managed.playbook.revoke", category: "change", targetType: "managed_playbook", targetId: id, metadata: { tenantId: row.databaseConfigId, template: row.template } }).catch(() => undefined);
	return rowOfPlaybook(row);
}

/** Whether an advisory affecting the environment is on CISA's KEV list (the Known CVEs read). */
export async function advisoryIsKev(databaseConfigId: string, advisory: string, asset: string, now = new Date()): Promise<boolean> {
	try {
		const { readExposuresWithLayers } = await import("@/lib/security/patch-feed/exposure-read");
		const { list } = await readExposuresWithLayers(databaseConfigId, now);
		const exposure = list.exposures.find((e) => e.advisory === advisory || e.aliases.includes(advisory));
		return !!exposure?.kev && exposure.assets.some((a) => a.name === asset);
	} catch {
		// Not knowing is not KEV.
		return false;
	}
}

/**
 * A Guard+ provider triggers a pre-approved playbook. It runs at once as the
 * admin who pre-approved it, inside the playbook's limits, is timed by the
 * playbook's longest duration, and the organisation is alerted. Refused for
 * a revoked playbook, another provider's, a grant that is not Guard+ any
 * more, or anything outside the limits.
 */
export async function triggerPlaybook(organisationId: string, playbookId: string, author: ProviderAuthor, input: PlaybookTriggerInput, options: { request?: Request; now?: Date } = {}): Promise<ActionRow> {
	const m = getMessage();
	const now = options.now ?? new Date();
	const prisma = await db();
	const playbook = await prisma.managedPlaybook.findFirst({ where: { id: playbookId, organisationId }, select: SELECT });
	if (!playbook) throw new ManagedError(m.MANAGED_PLAYBOOK_NOT_FOUND, 404);
	if (playbook.revokedAt) throw new ManagedError(m.MANAGED_PLAYBOOK_REVOKED, 409);
	if (playbook.providerKey !== author.providerKey) throw new ManagedError(m.MANAGED_PLAYBOOK_NOT_FOUND, 404);
	const grant = await currentGrantTier(organisationId, now);
	if (!grant || grant.providerKey !== author.providerKey || !tierMayRunPlaybooks(grant.tier)) throw new ManagedError(m.MANAGED_PLAYBOOK_TIER_REQUIRED, 403);
	const template = playbook.template as PlaybookTemplate;
	if (!(PLAYBOOK_TEMPLATES as readonly string[]).includes(template)) throw new ManagedError(m.MANAGED_PLAYBOOK_INVALID_TEMPLATE, 409);
	if (input.findingId) {
		const finding = await prisma.managedFinding.findFirst({ where: { id: input.findingId, organisationId }, select: { id: true, databaseConfigId: true } });
		if (!finding) throw new ManagedError(m.MANAGED_FINDING_NOT_FOUND, 404);
		if (finding.databaseConfigId && finding.databaseConfigId !== playbook.databaseConfigId) throw new ManagedError(m.MANAGED_ACTION_ENVIRONMENT_MISMATCH, 400);
	}
	const kev = input.params.kind === "virtual_patch" ? await advisoryIsKev(playbook.databaseConfigId, input.params.advisory, input.params.asset, now) : undefined;
	const scope = checkPlaybookScope(playbook, input, { kev });
	if (!scope.ok) throw new ManagedError(m.MANAGED_PLAYBOOK_OUT_OF_SCOPE[scope.reason], 400);
	const created = await prisma.managedActionRequest.create({
		data: {
			organisationId,
			databaseConfigId: playbook.databaseConfigId,
			providerGrantId: author.grantId,
			providerKey: author.providerKey,
			findingId: input.findingId,
			source: "playbook",
			playbookId: playbook.id,
			kind: PLAYBOOK_KIND[template],
			params: input.params as unknown as Prisma.InputJsonValue,
			reason: input.reason,
			durationMinutes: scope.durationMinutes,
			// Pre-approved: it runs now, as the admin who approved the playbook.
			status: ACTION_RUNNING,
			requestedByUserId: author.userId,
			requestedByName: author.name.slice(0, 200),
			decidedByUserId: playbook.approvedByUserId,
			decidedAt: now,
			expiresAt: requestExpiry(now),
		},
		select: ACTION_SELECT,
	});
	await prisma.managedPlaybook.update({ where: { id: playbook.id }, data: { lastTriggeredAt: now } });
	const requester = `provider:${author.providerKey}${author.userId ? `:${author.userId}` : ""}`;
	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({
		action: "managed.playbook.trigger",
		category: "change",
		targetType: "managed_action",
		targetId: created.id,
		metadata: { tenantId: playbook.databaseConfigId, playbookId: playbook.id, template, durationMinutes: scope.durationMinutes, findingId: input.findingId, ...auditParams(input.params) },
	}).catch(() => undefined);
	const ran = await runClaimed(created, { userId: playbook.approvedByUserId, organisationId, databaseConfigId: playbook.databaseConfigId }, { request: options.request, requester, now });
	if (input.findingId) {
		const { recordFirstResponse } = await import("@/lib/managed/findings");
		await recordFirstResponse(organisationId, input.findingId, null, now).catch(() => false);
	}
	const row = rowOf(ran);
	try {
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		await emitAlertEvent({
			organisationId,
			databaseConfigId: playbook.databaseConfigId,
			kind: "managed.action",
			severity: row.status === "executed" ? "warning" : "critical",
			title: row.status === "executed" ? m.MANAGED_ACTION_ALERT_PLAYBOOK(row.providerName, playbook.name, row.what) : m.MANAGED_ACTION_ALERT_PLAYBOOK_FAILED(row.providerName, playbook.name),
			link: `/alerts/findings?action=${row.id}`,
			dedupeKey: `managed.action:${row.id}:${row.status}`,
			attributes: { kind: row.kind, source: "playbook", status: row.status },
		});
	} catch (err) {
		consoleLog(`Managed playbook alert not raised: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return row;
}

