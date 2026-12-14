import prisma from "@/lib/prisma";
import { policyVersion } from "./decide";
import { resolveDelegator } from "./delegation";
import { listElevations, type ElevationView } from "./elevation";
import { decisionCounts, listDecisions, type DecisionRow } from "./log";
import { listReviews, reviewStatus, suggestionsFor, type ReviewView } from "./review";
import { activeOwnerIds, organisationOfTenant } from "./members";
import { effectiveMatrix, type EffectiveMatrix } from "./simulate";
import { loadAgentState, toProfileView } from "./state";
import type { Outcome, ProfileView } from "./types";

// SHIELD: agent authorization — what the screens read: the agent list with
// owners, purposes, risk, reviews and the kill switch, and one agent's
// effective permissions, decision log, elevations and reviews. Names of
// people are read for the people the records point at, in this
// organisation only.

const DAY_MS = 86_400_000;

export type AgentListRow = {
	id: string;
	name: string;
	description: string;
	tokenRevoked: boolean;
	lastUsedAt: string | null;
	grants: number;
	dataAuthorizations: number;
	profile: ProfileView | null;
	reviewDueAt: string | null;
	reviewOverdue: boolean;
	/** SHIELD: agent identity coverage — enrolled, live, and its owner is no longer an active member. */
	ownerOrphaned: boolean;
	pendingElevations: number;
	decisions7d: Record<Outcome, number>;
};

export type Person = { id: string; name: string; email: string };

const organisationOf = organisationOfTenant;

/** The people of this organisation among `ids`, for names on the screens. */
export async function peopleOf(tenantId: string, ids: (string | null | undefined)[]): Promise<Record<string, Person>> {
	const wanted = Array.from(new Set(ids.filter((v): v is string => !!v)));
	const organisationId = await organisationOf(tenantId);
	if (!wanted.length || !organisationId) return {};
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId, userId: { in: wanted } },
		select: { user: { select: { id: true, name: true, email: true } } },
	});
	return Object.fromEntries(rows.map((r) => [r.user.id, { id: r.user.id, name: r.user.name || r.user.email, email: r.user.email }]));
}

/** Members who may own an agent (anyone but an Auditor). */
export async function possibleOwners(tenantId: string): Promise<Person[]> {
	const organisationId = await organisationOf(tenantId);
	if (!organisationId) return [];
	const rows = await prisma.organisationUser.findMany({
		where: { organisationId, role: { not: "auditor" } },
		select: { user: { select: { id: true, name: true, email: true } } },
		take: 500,
	});
	// SHIELD: agent identity coverage — never somebody the identity provider has deactivated.
	const active = await activeOwnerIds(organisationId, rows.map((r) => r.user.id));
	return rows.filter((r) => active.has(r.user.id)).map((r) => ({ id: r.user.id, name: r.user.name || r.user.email, email: r.user.email })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function agentList(tenantId: string, now = new Date()) {
	const [agents, counts, pending] = await Promise.all([
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: tenantId },
			select: {
				id: true,
				name: true,
				description: true,
				revokedAt: true,
				lastUsedAt: true,
				authorizationProfile: true,
				_count: { select: { grants: true, dataAuthorizations: true } },
			},
			orderBy: { name: "asc" },
		}),
		decisionCounts(tenantId, new Date(now.getTime() - 7 * DAY_MS)),
		prisma.agentElevationRequest.groupBy({ by: ["agentId"], where: { databaseConfigId: tenantId, status: "submitted" }, _count: { _all: true } }),
	]);
	const pendingBy = new Map(pending.map((p) => [p.agentId, (p._count as { _all: number })._all]));
	const owners = agents.map((a) => a.authorizationProfile?.ownerUserId);
	const active = await activeOwnerIds(owners.some(Boolean) ? await organisationOf(tenantId) : null, owners);
	const rows: AgentListRow[] = agents.map((a) => {
		const profile = a.authorizationProfile ? toProfileView(a.authorizationProfile) : null;
		const review = profile ? reviewStatus(profile, now) : null;
		return {
			id: a.id,
			name: a.name,
			description: a.description,
			tokenRevoked: !!a.revokedAt,
			lastUsedAt: a.lastUsedAt ? a.lastUsedAt.toISOString() : null,
			grants: a._count.grants,
			dataAuthorizations: a._count.dataAuthorizations,
			profile,
			reviewDueAt: review?.dueAt ?? null,
			reviewOverdue: !!review?.overdue && !a.revokedAt,
			ownerOrphaned: !!profile && !profile.killedAt && !a.revokedAt && !active.has(profile.ownerUserId),
			pendingElevations: pendingBy.get(a.id) ?? 0,
			decisions7d: counts.get(a.id) ?? { allow: 0, deny: 0, needs_approval: 0 },
		};
	});
	const live = rows.filter((r) => !r.tokenRevoked && !r.profile?.killedAt);
	const summary = {
		agents: live.length,
		enrolled: live.filter((r) => r.profile).length,
		overdue: rows.filter((r) => r.reviewOverdue).length,
		orphaned: rows.filter((r) => r.ownerOrphaned).length,
		pending: rows.reduce((n, r) => n + r.pendingElevations, 0),
		killed: rows.filter((r) => r.profile?.killedAt).length,
		denied7d: rows.reduce((n, r) => n + r.decisions7d.deny + r.decisions7d.needs_approval, 0),
	};
	const people = await peopleOf(tenantId, rows.map((r) => r.profile?.ownerUserId));
	return { agents: rows, summary, people };
}

export type AgentDetail = {
	agent: AgentListRow;
	matrix: EffectiveMatrix;
	decisions: DecisionRow[];
	elevations: ElevationView[];
	reviews: ReviewView[];
	suggestions: Awaited<ReturnType<typeof suggestionsFor>>;
	people: Record<string, Person>;
};

export async function agentDetail(tenantId: string, agentId: string, options: { as?: string | null } = {}, now = new Date()): Promise<AgentDetail | null> {
	const state = await loadAgentState(tenantId, agentId, now, { withSpend: true, withOrgModels: true });
	if (!state) return null;
	const [list, delegator, decisions, elevations, reviews, suggestions] = await Promise.all([
		agentList(tenantId, now),
		resolveDelegator(tenantId, options.as),
		listDecisions(tenantId, { agentId, limit: 100 }),
		listElevations(tenantId, { agentId }),
		listReviews(tenantId, agentId),
		suggestionsFor(tenantId, agentId, now),
	]);
	const agent = list.agents.find((a) => a.id === agentId)!;
	const matrix = await effectiveMatrix(state, delegator, policyVersion(state), now);
	const people = await peopleOf(tenantId, [
		agent.profile?.ownerUserId,
		agent.profile?.killedByUserId,
		...decisions.map((d) => d.onBehalfOfUserId),
		...elevations.flatMap((e) => [e.requesterUserId, e.reviewerUserId, e.onBehalfOfUserId, e.onBehalfOfAssertedUserId]),
		...reviews.map((r) => r.reviewerUserId),
	]);
	return { agent, matrix, decisions, elevations, reviews, suggestions, people };
}
