import prisma from "@/lib/prisma";
import { unsealSubject } from "@/lib/platform/cases/subjects";
import { STORY_WINDOW_HOURS, type AttackStory, type AttackStoryStatus, type AttackStoryView } from "./types";

// SHIELD: AI attack story — what the case's Attack story screen reads. Only
// for a case of the caller's own environment. The stored story holds the
// client's network only; its full address is added for those who may change
// the firewall, and never when the client is who the case is about: then the
// audited reveal stays the only way to it.

const STATUSES: readonly AttackStoryStatus[] = ["pending", "running", "done", "skipped", "failed"];

export type StoryAccess = { clientIps: boolean; canAct: boolean; canBuild: boolean };

/** A stored story, if it is one: anything else reads as none. */
export function parseStory(raw: unknown): AttackStory | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const s = raw as AttackStory;
	return s.version === 1 && Array.isArray(s.steps) && s.path && Array.isArray(s.path.nodes) ? s : null;
}

export async function attackStoryView(tenantId: string, caseId: string, access: StoryAccess): Promise<AttackStoryView | null> {
	const found = await prisma.securityCase.findFirst({ where: { id: caseId, databaseConfigId: tenantId }, select: { id: true } });
	if (!found) return null;
	const row = await prisma.analystAttackStory.findFirst({ where: { caseId, databaseConfigId: tenantId } });
	const base = { canAct: access.canAct, canBuild: access.canBuild };
	if (!row) return { status: "none", reason: null, trigger: null, windowHours: STORY_WINDOW_HOURS.fallback, queuedAt: null, finishedAt: null, story: null, clientAddress: null, ...base };
	const story = parseStory(row.story);
	const showAddress = access.clientIps && !!story?.client && !story.client.isSubject;
	return {
		status: STATUSES.includes(row.status as AttackStoryStatus) ? (row.status as AttackStoryStatus) : "pending",
		reason: row.reason,
		trigger: row.trigger === "auto" ? "auto" : "manual",
		windowHours: row.windowHours,
		queuedAt: row.queuedAt.toISOString(),
		finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
		story,
		clientAddress: showAddress ? unsealSubject(row.targetSealed) : null,
		...base,
		// Nothing to act on without a client.
		canAct: access.canAct && !!story?.client && !!row.targetSealed,
	};
}
