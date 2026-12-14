import prisma from "@/lib/prisma";
import { getCase } from "@/lib/platform/cases/records";
import type { CaseDetail } from "@/lib/platform/cases/types";
import { encryptValue } from "@/utils/crypto";
import { consoleLog } from "@/utils/log";
import type { Pseudonymiser } from "../../privacy";
import { runAnalystTask, type AnalystTask, type AnalystTaskResult } from "../../service";
import { caseReferenceTime } from "../prompt";
import { assembleStory } from "./assemble";
import { gatherStory, liveStoryReader, type Gathered, type StoryReader } from "./gather";
import { ATTACK_STORY_SYSTEM_PROMPT, ATTACK_STORY_WRAP_UP, attackStoryBrief, promptRecords } from "./prompt";
import { storyWindow } from "./queries";
import type { StoryRecord } from "./records";
import type { AttackStory } from "./types";
import { mergeNarrated, validateStoryAnswer } from "./validate";

// SHIELD: AI attack story — the job, run by the analyst cron beside the case
// investigations, with the same lease, retry and expiry rules.
//
// It goes through runAnalystTask, so the analyst switch, the model, the plan's
// allowance and the organization's budget and hourly cap are all checked
// before anything is read: the records are gathered in `prepare`, which a
// refused run never reaches. The model answers once, without tools. Its answer
// is checked against the records (validate.ts); when nothing survives, or the
// model fails after the records were read, the story built from the records
// alone is kept and says so.
//
// Advisory: the story row and one timeline entry are the only writes. Nothing
// maps an alias to a name; the client's address is kept encrypted, apart from
// the story, and only for "Block this".

const LEASE_MS = 5 * 60_000;
const RETRY_DELAY_MS = 10 * 60_000;
const EXPIRE_MS = 24 * 3_600_000;
const MAX_ATTEMPTS = 2;
const RETRYABLE = new Set(["timeout", "rate_limited", "provider_error"]);
const MAX_OUTPUT_TOKENS = 2_000;

type Job = NonNullable<Awaited<ReturnType<typeof prisma.analystAttackStory.findFirst>>>;
type Outcome = "done" | "skipped" | "deferred" | "failed";

export type StoryDeps = {
	reader: StoryReader;
	run: (task: AnalystTask) => Promise<AnalystTaskResult>;
	getCase: (tenantId: string, id: string, now: Date) => Promise<CaseDetail | null>;
};

export const liveStoryDeps: StoryDeps = { reader: liveStoryReader, run: runAnalystTask, getCase };

const finish = (id: string, status: "skipped" | "failed", reason: string, now: Date) =>
	prisma.analystAttackStory.update({ where: { id }, data: { status, reason, lockedUntil: null, finishedAt: now } });

const seal = (value: string | undefined): string | null => {
	if (!value) return null;
	try {
		return encryptValue(value);
	} catch {
		return null;
	}
};

async function store(job: Job, story: AttackStory, gathered: Gathered, runId: string | null, reason: string | null, now: Date, status: string) {
	await prisma.analystAttackStory.update({
		where: { id: job.id },
		data: { status: "done", reason, story: story as unknown as object, targetSealed: seal(gathered.client?.client), runId, lockedUntil: null, finishedAt: now },
	});
	await prisma.securityCaseEvent.create({
		data: { caseId: job.caseId, databaseConfigId: job.databaseConfigId, action: "ai_attack_story", fromStatus: status, toStatus: status, changed: [], actorUserId: null },
	});
}

export async function buildAttackStory(job: Job, now: Date, deps: StoryDeps = liveStoryDeps): Promise<Outcome> {
	try {
		const detail = await deps.getCase(job.databaseConfigId, job.caseId, now);
		if (!detail) {
			await finish(job.id, "skipped", "error", now);
			return "skipped";
		}
		const window = storyWindow(caseReferenceTime(detail), job.windowHours, now);
		let gathered: Gathered | null = null;
		let draft: AttackStory | null = null;
		const ids = new Map<string, StoryRecord>();

		const result = await deps.run({
			organisationId: job.organisationId,
			databaseConfigId: job.databaseConfigId,
			// One of the investigator's runs: metered and capped with it.
			feature: "analyst.investigation",
			subject: { type: "case_story", id: detail.id },
			now: () => now,
			maxSteps: 1,
			maxOutputTokens: MAX_OUTPUT_TOKENS,
			prepare: async ({ pseudonymiser }: { pseudonymiser: Pseudonymiser }) => {
				gathered = await gatherStory(deps.reader, detail, job.databaseConfigId, window);
				draft = assembleStory({ ...gathered, window, now });
				const shown = promptRecords(gathered.records, draft).map((record, i) => ({ id: `E${i + 1}`, record }));
				for (const s of shown) ids.set(s.id, s.record);
				return {
					system: ATTACK_STORY_SYSTEM_PROMPT,
					brief: attackStoryBrief({ detail, client: draft.client, window: draft.window, shown, totalRecords: gathered.records.length, draft, p: pseudonymiser }),
					wrapUp: ATTACK_STORY_WRAP_UP,
					inputSummary: {
						records: gathered.records.length,
						shown: shown.length,
						client: !!gathered.client,
						windowHours: job.windowHours,
						trigger: job.trigger,
						failedReads: gathered.failed,
					},
				};
			},
		});

		if (result.status === "refused") {
			if (result.reason === "hourly_cap") {
				await prisma.analystAttackStory.update({ where: { id: job.id }, data: { status: "pending", lockedUntil: null, attempts: Math.max(0, job.attempts - 1) } });
				return "deferred";
			}
			await finish(job.id, "skipped", result.reason, now);
			return "skipped";
		}
		const g = gathered as Gathered | null;
		const d = draft as AttackStory | null;
		if (result.status === "failed") {
			if (RETRYABLE.has(result.errorCode) && job.attempts < MAX_ATTEMPTS) {
				await prisma.analystAttackStory.update({ where: { id: job.id }, data: { status: "pending", reason: result.errorCode === "timeout" ? "timeout" : "error", lockedUntil: new Date(now.getTime() + RETRY_DELAY_MS) } });
				return "deferred";
			}
			// The records were read: keep the story they tell, and say the AI could not narrate it.
			if (g && d) {
				await store(job, d, g, result.runId, "ai_failed", now, detail.status);
				return "done";
			}
			await finish(job.id, "failed", result.errorCode === "timeout" ? "timeout" : "error", now);
			return "failed";
		}
		if (!g || !d) {
			await finish(job.id, "failed", "error", now);
			return "failed";
		}
		const validated = validateStoryAnswer(result.text, ids, { byAddress: !!g.client?.byAddress, computeRate: g.computeRate });
		const story = mergeNarrated(d, validated);
		await store(job, story, g, result.runId, story.narratedBy === "ai" ? null : "ai_unusable", now, detail.status);
		return "done";
	} catch (err) {
		consoleLog(`AI attack story failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await finish(job.id, "failed", "error", now).catch(() => undefined);
		return "failed";
	}
}

export type StoryWorkerSummary = { claimed: number; done: number; skipped: number; deferred: number; failed: number; expired: number };

export async function processAttackStories({ now = new Date(), limit = 2, deps = liveStoryDeps }: { now?: Date; limit?: number; deps?: StoryDeps } = {}): Promise<StoryWorkerSummary> {
	const summary: StoryWorkerSummary = { claimed: 0, done: 0, skipped: 0, deferred: 0, failed: 0, expired: 0 };
	const expired = await prisma.analystAttackStory.updateMany({
		where: { status: "pending", queuedAt: { lt: new Date(now.getTime() - EXPIRE_MS) } },
		data: { status: "skipped", reason: "expired", lockedUntil: null, finishedAt: now },
	});
	summary.expired = expired.count;
	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	const due = await prisma.analystAttackStory.findMany({
		where: { OR: [{ status: "pending", ...unleased }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { queuedAt: "asc" },
		take: limit * 4,
	});
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const job of due) {
		if (summary.claimed >= limit) break;
		if (!(await gate.allows(job.organisationId))) continue;
		if (job.status === "running" && job.attempts >= MAX_ATTEMPTS) {
			const { count } = await prisma.analystAttackStory.updateMany({
				where: { id: job.id, status: "running", lockedUntil: { lt: now } },
				data: { status: "failed", reason: "error", lockedUntil: null, finishedAt: now },
			});
			summary.failed += count;
			continue;
		}
		const { count } = await prisma.analystAttackStory.updateMany({
			where: { id: job.id, status: job.status, ...(job.status === "pending" ? unleased : { lockedUntil: { lt: now } }) },
			data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 }, startedAt: now },
		});
		if (!count) continue;
		summary.claimed += 1;
		summary[await buildAttackStory({ ...job, status: "running", attempts: job.attempts + 1 }, now, deps)] += 1;
	}
	return summary;
}
