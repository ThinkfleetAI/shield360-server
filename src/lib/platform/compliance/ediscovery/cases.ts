import prisma from "@/lib/prisma";
import { caseHoldIds, visibleCases, type EdiscoveryActor, type OpenedCase } from "@/lib/platform/compliance/ediscovery/access";
import { ID_PATTERN } from "@/lib/platform/compliance/ediscovery/criteria";
import { reviewProgress } from "@/lib/platform/compliance/ediscovery/review";

// SHIELD: eDiscovery — cases: a matter, the legal holds it owns, and the
// people working on it. A case is closed, never deleted; a closed case can
// still be read and exported, but nothing in it changes until it is reopened.

export const BUILT_IN_TAGS = ["responsive", "not_responsive", "privileged"] as const;
export const MAX_CUSTOM_TAGS = 20;
const TAG = /^[a-z0-9][a-z0-9 _-]{0,39}$/;
export const MEMBER_ROLES = ["manager", "reviewer"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export type CaseError =
	| "name_required"
	| "bad_tag"
	| "too_many_tags"
	| "bad_status"
	| "reason_required"
	| "bad_hold"
	| "hold_not_found"
	| "hold_in_other_case"
	| "bad_member"
	| "member_not_found"
	| "case_closed"
	| "nothing_to_change";

const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

function parseTags(v: unknown): [CaseError, null] | [null, string[] | undefined] {
	if (v === undefined) return [null, undefined];
	if (!Array.isArray(v)) return ["bad_tag", null];
	const tags = Array.from(new Set(v.map((t) => (typeof t === "string" ? t.trim().toLowerCase() : ""))));
	if (tags.some((t) => !TAG.test(t) || (BUILT_IN_TAGS as readonly string[]).includes(t))) return ["bad_tag", null];
	if (tags.length > MAX_CUSTOM_TAGS) return ["too_many_tags", null];
	return [null, tags];
}

export type CaseInput = { name: string; matter?: string; description?: string; customTags: string[]; holdIds: string[] };

export function parseCaseInput(body: unknown): [CaseError, null] | [null, CaseInput] {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const name = text(raw.name, 200);
	if (!name) return ["name_required", null];
	const [tagErr, tags] = parseTags(raw.customTags);
	if (tagErr) return [tagErr, null];
	const holdIds = Array.isArray(raw.holdIds) ? Array.from(new Set(raw.holdIds.filter((h): h is string => typeof h === "string"))) : [];
	if (holdIds.some((h) => !ID_PATTERN.test(h)) || holdIds.length > 50) return ["bad_hold", null];
	return [null, { name, matter: text(raw.matter, 200), description: text(raw.description, 4000), customTags: tags || [], holdIds }];
}

export type CaseChange = {
	name?: string;
	matter?: string | null;
	description?: string | null;
	customTags?: string[];
	status?: "open" | "closed";
	reason?: string;
};

export function parseCaseChange(body: unknown): [CaseError, null] | [null, CaseChange] {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const change: CaseChange = {};
	if (raw.name !== undefined) {
		const name = text(raw.name, 200);
		if (!name) return ["name_required", null];
		change.name = name;
	}
	if (raw.matter !== undefined) change.matter = text(raw.matter, 200) ?? null;
	if (raw.description !== undefined) change.description = text(raw.description, 4000) ?? null;
	const [tagErr, tags] = parseTags(raw.customTags);
	if (tagErr) return [tagErr, null];
	if (tags) change.customTags = tags;
	if (raw.status !== undefined) {
		if (raw.status !== "open" && raw.status !== "closed") return ["bad_status", null];
		change.status = raw.status;
		const reason = text(raw.reason, 2000);
		if (raw.status === "closed" && !reason) return ["reason_required", null];
		change.reason = reason;
	}
	if (!Object.keys(change).length) return ["nothing_to_change", null];
	return [null, change];
}

/** Links holds to a case: each must be in the actor's environment and in no other case. */
async function linkable(actor: EdiscoveryActor, holdIds: string[], caseId?: string): Promise<CaseError | null> {
	if (!holdIds.length) return null;
	const holds = await prisma.legalHold.findMany({
		where: { id: { in: holdIds }, databaseConfigId: actor.tenantId, organisationId: actor.organisationId },
		select: { id: true },
	});
	if (holds.length !== holdIds.length) return "hold_not_found";
	const taken = await prisma.ediscoveryCaseHold.findMany({ where: { holdId: { in: holdIds } }, select: { caseId: true } });
	if (taken.some((t) => t.caseId !== caseId)) return "hold_in_other_case";
	return null;
}

export async function createCase(actor: EdiscoveryActor, input: CaseInput): Promise<[CaseError, null] | [null, OpenedCase]> {
	const refused = await linkable(actor, input.holdIds);
	if (refused) return [refused, null];
	const created = await prisma.$transaction(async (tx) => {
		const c = await tx.ediscoveryCase.create({
			data: {
				organisationId: actor.organisationId,
				databaseConfigId: actor.tenantId,
				name: input.name,
				matter: input.matter,
				description: input.description,
				customTags: input.customTags,
				createdByUserId: actor.userId,
			},
		});
		await tx.ediscoveryCaseMember.create({
			data: { caseId: c.id, organisationId: actor.organisationId, userId: actor.userId, role: "manager", addedByUserId: actor.userId },
		});
		if (input.holdIds.length) {
			await tx.ediscoveryCaseHold.createMany({
				data: input.holdIds.map((holdId) => ({ caseId: c.id, organisationId: actor.organisationId, holdId, linkedByUserId: actor.userId })),
			});
		}
		return c;
	});
	return [null, created];
}

export async function listCases(actor: EdiscoveryActor) {
	const cases = await prisma.ediscoveryCase.findMany({
		where: visibleCases(actor),
		orderBy: [{ status: "desc" }, { createdAt: "desc" }],
		include: { _count: { select: { holds: true, reviewSets: true, members: true } } },
	});
	return cases.map(({ _count, ...c }) => ({ ...c, holdCount: _count.holds, reviewSetCount: _count.reviewSets, memberCount: _count.members }));
}

/** A case with its holds, members, review sets (with progress) and recent searches. */
export async function caseDetail(actor: EdiscoveryActor, c: OpenedCase) {
	const holdIds = await caseHoldIds(c);
	const [holds, members, sets, searches] = await Promise.all([
		prisma.legalHold.findMany({
			where: { id: { in: holdIds } },
			select: { id: true, name: true, reference: true, status: true, custodians: true, dataFrom: true, dataTo: true, preservedCounts: true, lastPreservedAt: true },
			orderBy: { createdAt: "desc" },
		}),
		prisma.ediscoveryCaseMember.findMany({ where: { caseId: c.id }, orderBy: { createdAt: "asc" } }),
		prisma.ediscoveryReviewSet.findMany({ where: { caseId: c.id }, orderBy: { createdAt: "desc" } }),
		prisma.ediscoverySearch.findMany({ where: { caseId: c.id }, orderBy: { createdAt: "desc" }, take: 10 }),
	]);
	const users = await prisma.user.findMany({
		where: { id: { in: Array.from(new Set([...members.map((m) => m.userId), ...searches.map((s) => s.runByUserId)])) } },
		select: { id: true, email: true, name: true },
	});
	const who = new Map(users.map((u) => [u.id, u]));
	const progress = await Promise.all(sets.map((s) => reviewProgress(s.id)));
	return {
		case: c,
		holds,
		members: members.map((m) => ({ ...m, email: who.get(m.userId)?.email ?? null, name: who.get(m.userId)?.name ?? null })),
		reviewSets: sets.map((s, i) => ({ ...s, progress: progress[i] })),
		searches: searches.map((s) => ({ ...s, runByEmail: who.get(s.runByUserId)?.email ?? null })),
		tags: [...BUILT_IN_TAGS, ...c.customTags],
		canManage: actor.can("ediscovery.manage"),
		canReview: actor.can("ediscovery.review"),
		canExport: actor.can("ediscovery.export"),
	};
}

export async function changeCase(actor: EdiscoveryActor, c: OpenedCase, change: CaseChange): Promise<[CaseError, null] | [null, OpenedCase]> {
	// A closed case only reopens; nothing else about it changes while closed.
	if (c.status === "closed" && change.status !== "open") return ["case_closed", null];
	const data: Record<string, unknown> = {};
	if (change.name !== undefined) data.name = change.name;
	if (change.matter !== undefined) data.matter = change.matter;
	if (change.description !== undefined) data.description = change.description;
	if (change.customTags !== undefined) data.customTags = change.customTags;
	if (change.status === "closed" && c.status !== "closed") {
		Object.assign(data, { status: "closed", closedAt: new Date(), closedByUserId: actor.userId, closeReason: change.reason });
	} else if (change.status === "open" && c.status !== "open") {
		Object.assign(data, { status: "open", closedAt: null, closedByUserId: null, closeReason: null });
	}
	if (!Object.keys(data).length) return ["nothing_to_change", null];
	return [null, await prisma.ediscoveryCase.update({ where: { id: c.id }, data })];
}

export async function setCaseHold(actor: EdiscoveryActor, c: OpenedCase, holdId: unknown, link: boolean): Promise<CaseError | null> {
	if (c.status === "closed") return "case_closed";
	if (typeof holdId !== "string" || !ID_PATTERN.test(holdId)) return "bad_hold";
	if (!link) {
		await prisma.ediscoveryCaseHold.deleteMany({ where: { caseId: c.id, holdId } });
		return null;
	}
	const refused = await linkable(actor, [holdId], c.id);
	if (refused) return refused;
	await prisma.ediscoveryCaseHold.upsert({
		where: { holdId },
		create: { caseId: c.id, organisationId: actor.organisationId, holdId, linkedByUserId: actor.userId },
		update: {},
	});
	return null;
}

/** Adds a member of the organisation by e-mail, or changes their role. */
export async function addMember(actor: EdiscoveryActor, c: OpenedCase, email: unknown, role: unknown): Promise<[CaseError, null] | [null, { userId: string }]> {
	if (c.status === "closed") return ["case_closed", null];
	const address = typeof email === "string" ? email.trim().toLowerCase() : "";
	if (!address || address.length > 320 || !address.includes("@")) return ["bad_member", null];
	const memberRole: MemberRole = role === "manager" ? "manager" : "reviewer";
	const membership = await prisma.organisationUser.findFirst({
		where: { organisationId: actor.organisationId, user: { email: { equals: address, mode: "insensitive" } } },
		select: { userId: true },
	});
	if (!membership) return ["member_not_found", null];
	await prisma.ediscoveryCaseMember.upsert({
		where: { caseId_userId: { caseId: c.id, userId: membership.userId } },
		create: { caseId: c.id, organisationId: actor.organisationId, userId: membership.userId, role: memberRole, addedByUserId: actor.userId },
		update: { role: memberRole },
	});
	return [null, { userId: membership.userId }];
}

export async function removeMember(c: OpenedCase, userId: unknown): Promise<CaseError | null> {
	if (c.status === "closed") return "case_closed";
	if (typeof userId !== "string" || !userId || userId.length > 64) return "bad_member";
	const { count } = await prisma.ediscoveryCaseMember.deleteMany({ where: { caseId: c.id, userId } });
	return count ? null : "member_not_found";
}
