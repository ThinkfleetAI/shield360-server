import prisma from "@/lib/prisma";
import type { Environment } from "@/lib/platform/response-rules/store";
import { COMMENT_MAX, DISMISS_REASON_MAX, JOURNEY_COMMENTS_MAX, isRecommendationId, type JourneyComment, type JourneyRecommendationId } from "./shared";

// SHIELD: security journey — what people change: dismissing a recommendation
// (with a reason), restoring it, assigning it, and commenting. Every write
// names the environment the route resolved (never one from the request) and
// a recommendation id from the catalog. The routes check permissions and
// audit; the input parsing here is pure.

export type JourneyAction =
	| { action: "dismiss"; reason: string }
	| { action: "restore" }
	| { action: "assign"; userId: string }
	| { action: "unassign" };

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Collapses control characters and trims; null for anything not a string. */
export function cleanJourneyText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	// eslint-disable-next-line no-control-regex
	return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
}

/** The body of a change, or the field that is wrong. */
export function parseJourneyAction(body: unknown): { ok: true; value: JourneyAction } | { ok: false; field: string } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "action" };
	const b = body as Record<string, unknown>;
	switch (b.action) {
		case "dismiss": {
			const reason = cleanJourneyText(b.reason);
			if (!reason || reason.length > DISMISS_REASON_MAX) return { ok: false, field: "reason" };
			return { ok: true, value: { action: "dismiss", reason } };
		}
		case "restore":
			return { ok: true, value: { action: "restore" } };
		case "assign":
			if (typeof b.userId !== "string" || !USER_ID.test(b.userId)) return { ok: false, field: "userId" };
			return { ok: true, value: { action: "assign", userId: b.userId } };
		case "unassign":
			return { ok: true, value: { action: "unassign" } };
		default:
			return { ok: false, field: "action" };
	}
}

export function parseJourneyComment(body: unknown): { ok: true; value: string } | { ok: false } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false };
	const text = cleanJourneyText((body as Record<string, unknown>).body);
	return text && text.length <= COMMENT_MAX ? { ok: true, value: text } : { ok: false };
}

/** A recommendation id from a route parameter, or null. */
export const recommendationOf = (value: string | null): JourneyRecommendationId | null => (isRecommendationId(value) ? value : null);

/** Whether the user is a member of the organisation who may be given work (not a provider's staff or an Auditor). */
export async function isAssignableMember(organisationId: string, userId: string): Promise<boolean> {
	const { isFixedAccessRole } = await import("@/lib/rbac/catalog");
	const row = await prisma.organisationUser.findFirst({ where: { organisationId, userId }, select: { role: true } });
	return !!row && !isFixedAccessRole(row.role);
}

export async function applyJourneyAction(env: Environment, id: JourneyRecommendationId, change: JourneyAction, actorUserId: string, now = new Date()) {
	const scope = { organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: env.databaseConfigId, recommendationId: id };
	const data =
		change.action === "dismiss"
			? { dismissedAt: now, dismissedReason: change.reason, dismissedByUserId: actorUserId }
			: change.action === "restore"
				? { dismissedAt: null, dismissedReason: null, dismissedByUserId: null }
				: change.action === "assign"
					? { assigneeUserId: change.userId, assignedAt: now, assignedByUserId: actorUserId }
					: { assigneeUserId: null, assignedAt: null, assignedByUserId: null };
	return prisma.securityJourneyItem.upsert({
		where: { databaseConfigId_recommendationId: { databaseConfigId: env.databaseConfigId, recommendationId: id } },
		create: { ...scope, ...data },
		update: data,
	});
}

export async function listJourneyComments(env: Environment, id: JourneyRecommendationId): Promise<JourneyComment[]> {
	const rows = await prisma.securityJourneyComment.findMany({
		where: { organisationId: env.organisationId, databaseConfigId: env.databaseConfigId, recommendationId: id },
		orderBy: { createdAt: "desc" },
		take: JOURNEY_COMMENTS_MAX,
		select: { id: true, authorName: true, providerKey: true, body: true, createdAt: true },
	});
	return rows.map((r) => ({ id: r.id, author: r.authorName, provider: r.providerKey ?? null, body: r.body, createdAt: r.createdAt.toISOString() }));
}

export async function addJourneyComment(env: Environment, id: JourneyRecommendationId, author: { userId: string; name: string; providerKey: string | null }, body: string): Promise<JourneyComment> {
	const row = await prisma.securityJourneyComment.create({
		data: {
			organisationId: env.organisationId,
			projectId: env.projectId,
			databaseConfigId: env.databaseConfigId,
			recommendationId: id,
			authorUserId: author.userId,
			authorName: author.name.slice(0, 200),
			providerKey: author.providerKey,
			body,
		},
	});
	return { id: row.id, author: row.authorName, provider: row.providerKey ?? null, body: row.body, createdAt: row.createdAt.toISOString() };
}
