import prisma from "@/lib/prisma";
import {
	COMPLIANCE_ITEMS,
	COMPLIANCE_STATUSES,
	TRUST_POLICIES,
	isDraftText,
	policyVisibility,
	type AccessRequestStatus,
	type ComplianceKey,
	type ComplianceStatus,
	type ComplianceUpdate,
	type PolicyAccess,
	type PolicyUpdate,
	type PolicyVisibility,
	type TrustPolicy,
} from "./catalog";
import type { AccessRequestInput } from "./access-requests";
import { TRUST_POLICY_TEXTS } from "./policy-texts";

// SHIELD: trust center — what platform administrators saved, merged over the
// catalog's defaults, and the access requests. Shield360's own records: no
// organization scope, and every writer is checked as a platform administrator
// by the route before it gets here.

export const policyText = (policy: TrustPolicy): string | undefined => TRUST_POLICY_TEXTS[policy.file];

export type ComplianceView = { key: ComplianceKey; status: ComplianceStatus; note: string; updatedAt: string | null };

export async function readCompliance(): Promise<ComplianceView[]> {
	const rows = await prisma.trustComplianceStatus.findMany({ select: { key: true, status: true, note: true, updatedAt: true }, take: 100 });
	const byKey = new Map(rows.map((r) => [r.key, r]));
	return COMPLIANCE_ITEMS.map((item) => {
		const row = byKey.get(item.key);
		const saved = row && (COMPLIANCE_STATUSES as readonly string[]).includes(row.status) ? row : null;
		const status = (saved?.status as ComplianceStatus | undefined) ?? item.defaultStatus;
		return { key: item.key, status, note: saved?.note ?? "", updatedAt: saved ? saved.updatedAt.toISOString() : null };
	});
}

export async function saveCompliance(update: ComplianceUpdate, userId: string): Promise<void> {
	await prisma.trustComplianceStatus.upsert({
		where: { key: update.key },
		create: { key: update.key, status: update.status, note: update.note, updatedByUserId: userId },
		update: { status: update.status, note: update.note, updatedByUserId: userId },
	});
}

export type PolicyAdminView = {
	slug: string;
	approved: boolean;
	access: PolicyAccess;
	/** The text still carries the draft banner: it cannot be published. */
	draft: boolean;
	visibility: PolicyVisibility;
	approvedAt: string | null;
};

export async function readPolicies(): Promise<PolicyAdminView[]> {
	const rows = await prisma.trustPolicyState.findMany({ select: { slug: true, approved: true, access: true, approvedAt: true }, take: 100 });
	const bySlug = new Map(rows.map((r) => [r.slug, r]));
	return TRUST_POLICIES.map((policy) => {
		const saved = bySlug.get(policy.slug) ?? null;
		const text = policyText(policy);
		const visibility = policyVisibility(policy, saved, text);
		return {
			slug: policy.slug,
			approved: saved ? saved.approved : policy.approved,
			access: saved && (saved.access === "public" || saved.access === "request") ? saved.access : policy.defaultAccess,
			draft: isDraftText(text),
			visibility,
			approvedAt: saved?.approvedAt ? saved.approvedAt.toISOString() : null,
		};
	});
}

export type SavePolicyResult = "saved" | "draft";

/** Saves a policy's publication. Approving one whose text is still a draft is refused. */
export async function savePolicy(update: PolicyUpdate, userId: string, now = new Date()): Promise<SavePolicyResult> {
	const policy = TRUST_POLICIES.find((p) => p.slug === update.slug)!;
	if (update.approved && isDraftText(policyText(policy))) return "draft";
	const existing = await prisma.trustPolicyState.findUnique({ where: { slug: update.slug }, select: { approved: true } });
	const newlyApproved = update.approved && !existing?.approved;
	await prisma.trustPolicyState.upsert({
		where: { slug: update.slug },
		create: {
			slug: update.slug,
			approved: update.approved,
			access: update.access,
			approvedAt: update.approved ? now : null,
			approvedByUserId: update.approved ? userId : null,
			updatedByUserId: userId,
		},
		update: {
			approved: update.approved,
			access: update.access,
			updatedByUserId: userId,
			...(newlyApproved ? { approvedAt: now, approvedByUserId: userId } : {}),
			...(!update.approved ? { approvedAt: null, approvedByUserId: null } : {}),
		},
	});
	return "saved";
}

export type AccessRequestView = {
	id: string;
	name: string;
	email: string;
	company: string;
	reason: string;
	policies: string[];
	ndaAcceptedAt: string;
	status: string;
	reviewedAt: string | null;
	createdAt: string;
};

export async function createAccessRequest(input: AccessRequestInput, now = new Date()): Promise<{ id: string }> {
	return prisma.trustAccessRequest.create({ data: { ...input, ndaAcceptedAt: now }, select: { id: true } });
}

const ACCESS_REQUEST_PAGE = 200;

export async function listAccessRequests(): Promise<AccessRequestView[]> {
	const rows = await prisma.trustAccessRequest.findMany({
		orderBy: { createdAt: "desc" },
		take: ACCESS_REQUEST_PAGE,
		select: { id: true, name: true, email: true, company: true, reason: true, policies: true, ndaAcceptedAt: true, status: true, reviewedAt: true, createdAt: true },
	});
	return rows.map((r) => ({
		...r,
		ndaAcceptedAt: r.ndaAcceptedAt.toISOString(),
		reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
		createdAt: r.createdAt.toISOString(),
	}));
}

/** Records a decision. False when there is no such request. */
export async function reviewAccessRequest(id: string, status: AccessRequestStatus, userId: string, now = new Date()): Promise<boolean> {
	const { count } = await prisma.trustAccessRequest.updateMany({
		where: { id },
		data: status === "pending" ? { status, reviewedAt: null, reviewedByUserId: null } : { status, reviewedAt: now, reviewedByUserId: userId },
	});
	return count > 0;
}
