import prisma from "@/lib/prisma";
import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import { reviewDueAt } from "./alerts";
import { activeOwnerIds, organisationOfTenant } from "./members";
// SHIELD: inbound agents — other organisations' agents checked at this environment's own APIs.
import { inboundEvidence, operatorsSeen, type InboundEvidence } from "@/lib/platform/inbound-agents/log";
import type { OperatorSeen } from "@/lib/platform/inbound-agents/types";

// SHIELD: agent authorization — evidence.
//
// For the controls (agents.authorized, controls/checks.ts): how many live
// agents there are, how many are enrolled with an owner and a purpose, how
// many reviews are past due, and the period's decisions, elevations and
// reviews. For the evidence package (agent-authorization.json and .csv): one
// row per agent with its owner, purpose, risk, grants, last review and kill
// switch, and the period's reviews, elevations and decision counts. Names,
// ids, codes and counts: never a token, an argument or a prompt.
//
// SHIELD: agent identity coverage — an enrolled agent whose owner is no
// longer an active member of the organisation (removed, deactivated or
// deprovisioned) is counted as orphaned, and its package row says so.

export type AgentAuthorizationEvidence = {
	/** Agents whose token is live. */
	agents: number;
	enrolled: number;
	/** Live agents holding a grant or data authorization with no owner and purpose recorded. */
	unenrolled: number;
	/** SHIELD: live, enrolled agents whose owner is no longer an active member of the organisation. */
	orphaned: number;
	overdueReviews: number;
	killed: number;
	reviews: number;
	decisions: { allow: number; deny: number; needsApproval: number };
	elevations: { requested: number; approved: number; rejected: number };
	/**
	 * SHIELD: inbound agents — the period's checks of agents calling this
	 * environment's own APIs with an agent passport (the inbound decision
	 * log): how many, denied, blocked, and how many operators.
	 */
	inbound: InboundEvidence;
};

type Window = { start: Date; end: Date };

/**
 * A review late by up to this many days is flagged and alerted on its due
 * date but is not yet a control gap: the owner has time to do it.
 */
export const REVIEW_GRACE_DAYS = 14;

export async function agentAuthorizationEvidence(tenantId: string, window: Window, now = new Date()): Promise<AgentAuthorizationEvidence> {
	const range = { gte: window.start, lt: window.end };
	const [agents, decisions, elevations, reviews, inbound] = await Promise.all([
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: tenantId },
			select: {
				id: true,
				revokedAt: true,
				_count: { select: { grants: true, dataAuthorizations: true } },
				authorizationProfile: { select: { ownerUserId: true, lastReviewedAt: true, createdAt: true, reviewIntervalDays: true, killedAt: true } },
			},
		}),
		prisma.agentAuthorizationDecision.groupBy({ by: ["outcome"], where: { databaseConfigId: tenantId, createdAt: range, point: { not: "simulate" } }, _count: { _all: true } }),
		prisma.agentElevationRequest.findMany({ where: { databaseConfigId: tenantId, OR: [{ createdAt: range }, { decidedAt: range }] }, select: { status: true, createdAt: true, decidedAt: true } }),
		prisma.agentAccessReview.count({ where: { databaseConfigId: tenantId, createdAt: range } }),
		inboundEvidence(tenantId, window),
	]);
	const live = agents.filter((a) => !a.revokedAt && !a.authorizationProfile?.killedAt);
	const owners = live.map((a) => a.authorizationProfile?.ownerUserId);
	const active = await activeOwnerIds(owners.some(Boolean) ? await organisationOfTenant(tenantId) : null, owners);
	const count = (outcome: string) => (decisions.find((d) => d.outcome === outcome)?._count as { _all: number } | undefined)?._all ?? 0;
	const inRange = (d: Date | null) => !!d && d >= window.start && d < window.end;
	return {
		agents: live.length,
		enrolled: live.filter((a) => a.authorizationProfile).length,
		unenrolled: live.filter((a) => !a.authorizationProfile && a._count.grants + a._count.dataAuthorizations > 0).length,
		orphaned: live.filter((a) => a.authorizationProfile && !active.has(a.authorizationProfile.ownerUserId)).length,
		// Late past the grace: the alert is raised on the due date, the control gap after REVIEW_GRACE_DAYS.
		overdueReviews: live.filter((a) => a.authorizationProfile && reviewDueAt(a.authorizationProfile).getTime() + REVIEW_GRACE_DAYS * 86_400_000 <= now.getTime()).length,
		killed: agents.filter((a) => a.authorizationProfile?.killedAt).length,
		reviews,
		decisions: { allow: count("allow"), deny: count("deny"), needsApproval: count("needs_approval") },
		elevations: {
			requested: elevations.filter((e) => inRange(e.createdAt)).length,
			approved: elevations.filter((e) => e.status === "approved" && inRange(e.decidedAt)).length,
			rejected: elevations.filter((e) => e.status === "rejected" && inRange(e.decidedAt)).length,
		},
		inbound,
	};
}

// ---------------------------------------------------------------- evidence package

export type PackageAgentRow = {
	agentId: string;
	name: string;
	enrolled: boolean;
	ownerUserId: string | null;
	/** SHIELD: false when the owner is no longer an active member (orphaned); null with no owner. */
	ownerActive: boolean | null;
	purpose: string;
	riskTier: string | null;
	grants: number;
	dataAuthorizations: number;
	models: number;
	destinations: number;
	dailySpendUsd: number | null;
	monthlySpendUsd: number | null;
	lastReviewedAt: string | null;
	reviewDueAt: string | null;
	reviewOverdue: boolean;
	killedAt: string | null;
	tokenRevoked: boolean;
};

export type AgentAuthorizationPeriod = {
	period: { from: string; to: string };
	summary: AgentAuthorizationEvidence;
	agents: PackageAgentRow[];
	reviews: { id: string; agentId: string; reviewerUserId: string; outcome: string; removedGrants: number; policyVersion: string; createdAt: string }[];
	elevations: { id: string; agentId: string; dimension: string; target: string; action: string; status: string; requesterUserId: string; reviewerUserId: string | null; createdAt: string; decidedAt: string | null; grantExpiresAt: string | null }[];
	/** SHIELD: inbound agents — the operators whose agents were checked in the period (counts are in summary.inbound). */
	inboundOperators: OperatorSeen[];
};

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** The package's agent authorization section for one environment and period. At most `limit` rows a list. */
export async function readAgentAuthorizationPeriod(tenantId: string, from: string, to: string, limit: number, now = new Date()): Promise<AgentAuthorizationPeriod> {
	const window = { start: new Date(`${from}T00:00:00.000Z`), end: new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000) };
	const range = { gte: window.start, lt: window.end };
	const [summary, agents, reviews, elevations, inboundOperators] = await Promise.all([
		agentAuthorizationEvidence(tenantId, window, now),
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: tenantId },
			select: { id: true, name: true, revokedAt: true, _count: { select: { grants: true, dataAuthorizations: true } }, authorizationProfile: true },
			orderBy: { name: "asc" },
			take: limit,
		}),
		prisma.agentAccessReview.findMany({ where: { databaseConfigId: tenantId, createdAt: range }, orderBy: { createdAt: "asc" }, take: limit }),
		prisma.agentElevationRequest.findMany({ where: { databaseConfigId: tenantId, OR: [{ createdAt: range }, { decidedAt: range }] }, orderBy: { createdAt: "asc" }, take: limit }),
		operatorsSeen(tenantId, window.start, window.end, limit),
	]);
	const owners = agents.map((a) => a.authorizationProfile?.ownerUserId);
	const active = await activeOwnerIds(owners.some(Boolean) ? await organisationOfTenant(tenantId) : null, owners);
	return {
		period: { from, to },
		summary,
		agents: agents.map((a) => {
			const p = a.authorizationProfile;
			const due = p ? reviewDueAt(p) : null;
			return {
				agentId: a.id,
				name: a.name,
				enrolled: !!p,
				ownerUserId: p?.ownerUserId ?? null,
				ownerActive: p ? active.has(p.ownerUserId) : null,
				purpose: p?.purpose ?? "",
				riskTier: p?.riskTier ?? null,
				grants: a._count.grants,
				dataAuthorizations: a._count.dataAuthorizations,
				models: p?.models.length ?? 0,
				destinations: p?.destinations.length ?? 0,
				dailySpendUsd: p?.dailySpendUsd ?? null,
				monthlySpendUsd: p?.monthlySpendUsd ?? null,
				lastReviewedAt: iso(p?.lastReviewedAt),
				reviewDueAt: iso(due),
				reviewOverdue: !!due && !p?.killedAt && !a.revokedAt && due.getTime() <= now.getTime(),
				killedAt: iso(p?.killedAt),
				tokenRevoked: !!a.revokedAt,
			};
		}),
		reviews: reviews.map((r) => ({ id: r.id, agentId: r.agentId, reviewerUserId: r.reviewerUserId, outcome: r.outcome, removedGrants: r.removedGrants, policyVersion: r.policyVersion, createdAt: r.createdAt.toISOString() })),
		elevations: elevations.map((e) => ({
			id: e.id,
			agentId: e.agentId,
			dimension: e.dimension,
			target: e.target,
			action: e.action,
			status: e.status,
			requesterUserId: e.requesterUserId,
			reviewerUserId: e.reviewerUserId,
			createdAt: e.createdAt.toISOString(),
			decidedAt: iso(e.decidedAt),
			grantExpiresAt: iso(e.grantExpiresAt),
		})),
		inboundOperators,
	};
}

/** One row per agent; a leading = + - @ is defused, as purposes are typed by people. */
export function agentAuthorizationCsv(period: AgentAuthorizationPeriod): string {
	const header = [
		"agent_id",
		"name",
		"enrolled",
		"owner_user_id",
		"purpose",
		"risk_tier",
		"grants",
		"data_authorizations",
		"models",
		"destinations",
		"daily_spend_usd",
		"monthly_spend_usd",
		"last_reviewed_at",
		"review_due_at",
		"review_overdue",
		"killed_at",
		"token_revoked",
		// SHIELD: agent identity coverage — appended, so earlier columns keep their places.
		"owner_active",
	];
	const yes = (b: boolean) => (b ? "yes" : "no");
	const rows = period.agents.map((a) => [
		a.agentId,
		a.name,
		yes(a.enrolled),
		a.ownerUserId ?? "",
		a.purpose,
		a.riskTier ?? "",
		a.grants,
		a.dataAuthorizations,
		a.models,
		a.destinations,
		a.dailySpendUsd ?? "",
		a.monthlySpendUsd ?? "",
		a.lastReviewedAt ?? "",
		a.reviewDueAt ?? "",
		yes(a.reviewOverdue),
		a.killedAt ?? "",
		yes(a.tokenRevoked),
		a.ownerActive === null ? "" : yes(a.ownerActive),
	]);
	return "﻿" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell as string | number)).join(",")).join("\r\n") + "\r\n";
}
