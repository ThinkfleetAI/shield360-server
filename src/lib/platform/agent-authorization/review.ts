import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { leastPrivilege, type AccessFinding } from "@/lib/platform/agent-gateway/least-privilege";
import { reviewDueAt } from "./alerts";
import { policyVersion } from "./decide";
import { loadAgentState } from "./state";
import { LIMITS } from "./types";

// SHIELD: agent authorization — periodic access reviews.
//
// Each enrolled agent is reviewed every reviewIntervalDays: what it holds
// against what it used (the least-privilege view, agent-gateway/
// least-privilege.ts: idle agents, unused grants, unused tools, grants to
// every tool when it uses a few). The reviewer removes what is not needed and
// attests the rest; the review keeps the suggestions as they stood, what was
// removed and the policy version it left in force. Its owner may always
// review their own agent; anyone else needs agent_authorization.review. A
// review past its due date raises an alert (alerts.ts) and is a gap in the
// agents.authorized evidence check.

export type ReviewView = {
	id: string;
	agentId: string;
	reviewerUserId: string;
	outcome: string;
	findings: AccessFinding[];
	removedGrants: number;
	notes: string;
	policyVersion: string;
	createdAt: string;
};

type ReviewRow = Omit<ReviewView, "createdAt" | "findings"> & { createdAt: Date; findings: unknown };

export const toReviewView = (row: ReviewRow): ReviewView => ({
	...row,
	findings: Array.isArray(row.findings) ? (row.findings as AccessFinding[]) : [],
	createdAt: row.createdAt.toISOString(),
});

export class ReviewError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 = 400) {
		super(message);
	}
}

/** The unused-access suggestions for one agent now. A read failure gives none rather than failing the page. */
export async function suggestionsFor(tenantId: string, agentId: string, now = new Date()): Promise<AccessFinding[]> {
	try {
		const report = await leastPrivilege(tenantId, now);
		return report.findings.filter((f) => f.agentId === agentId);
	} catch {
		return [];
	}
}

export type ReviewInput = { removeGrantIds: string[]; notes: string };

export function parseReviewInput(body: unknown): ReviewInput {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new ReviewError(m.MALFORMED_INPUTS);
	const raw = body as Record<string, unknown>;
	if (raw.removeGrantIds !== undefined && !Array.isArray(raw.removeGrantIds)) throw new ReviewError(m.MALFORMED_INPUTS);
	const ids = ((raw.removeGrantIds as unknown[]) ?? []).filter((v): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v));
	if (ids.length !== ((raw.removeGrantIds as unknown[]) ?? []).length || ids.length > 500) throw new ReviewError(m.MALFORMED_INPUTS);
	const notes = typeof raw.notes === "string" ? raw.notes.trim().slice(0, LIMITS.notes) : "";
	return { removeGrantIds: Array.from(new Set(ids)), notes };
}

/** Records one review: removes the grants named (this agent's only), attests the rest, restarts the clock. */
export async function submitReview(
	tenantId: string,
	agentId: string,
	input: ReviewInput,
	reviewer: { userId: string; canReview: boolean },
	now = new Date()
): Promise<ReviewView> {
	const m = getMessage();
	const profile = await prisma.agentAuthorizationProfile.findFirst({ where: { agentId, databaseConfigId: tenantId } });
	if (!profile) throw new ReviewError(m.AGENT_AUTHZ_NOT_ENROLLED, 409);
	if (!reviewer.canReview && reviewer.userId !== profile.ownerUserId) throw new ReviewError(m.AGENT_AUTHZ_REVIEW_NOT_ALLOWED, 403);
	const findings = await suggestionsFor(tenantId, agentId, now);
	let removed = 0;
	if (input.removeGrantIds.length) {
		// Every grant named must be this agent's, in this environment, before any is removed.
		const owned = await prisma.agentGrant.findMany({ where: { id: { in: input.removeGrantIds }, agentId, databaseConfigId: tenantId }, select: { id: true } });
		if (owned.length !== input.removeGrantIds.length) throw new ReviewError(m.AGENT_AUTHZ_GRANT_NOT_FOUND, 404);
		const { count } = await prisma.agentGrant.deleteMany({ where: { id: { in: input.removeGrantIds }, agentId, databaseConfigId: tenantId } });
		removed = count;
	}
	const state = await loadAgentState(tenantId, agentId, now);
	const version = state ? policyVersion(state) : "none";
	const row = await prisma.agentAccessReview.create({
		data: {
			databaseConfigId: tenantId,
			agentId,
			reviewerUserId: reviewer.userId,
			outcome: removed ? "changed" : "attested",
			findings: findings as never,
			removedGrants: removed,
			notes: input.notes,
			policyVersion: version,
			createdAt: now,
		},
	});
	await prisma.agentAuthorizationProfile.update({ where: { id: profile.id }, data: { lastReviewedAt: now, reviewOverdueAlertedFor: null } });
	return toReviewView(row as never);
}

export async function listReviews(tenantId: string, agentId: string, limit = 50): Promise<ReviewView[]> {
	const rows = await prisma.agentAccessReview.findMany({ where: { databaseConfigId: tenantId, agentId }, orderBy: { createdAt: "desc" }, take: limit });
	return rows.map((r) => toReviewView(r as never));
}

/** Review state for the list: due date, overdue. */
export function reviewStatus(profile: { lastReviewedAt: string | null; createdAt: string; reviewIntervalDays: number; killedAt: string | null }, now = new Date()) {
	const due = reviewDueAt(profile);
	return { dueAt: due.toISOString(), overdue: !profile.killedAt && due.getTime() <= now.getTime() };
}
