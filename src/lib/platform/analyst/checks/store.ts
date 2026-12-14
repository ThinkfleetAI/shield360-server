import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { parseSubjects, type Subject } from "../privacy";
import type { CheckKind, EvidenceRef, FindingStatus } from "../types";
import type { FindingRow } from "../findings";
import { describeCheck, docsFor, type AnyCheck } from "./registry";
import type { CheckHit, CheckWindow, RenderedText } from "./types";

// A scan's hits, made into findings — and a finding nobody's scan found again,
// closed.
//
//   dedupe       one finding per environment, check and subject: the key is
//                the check and a hash of what the hit is about, so a scan run
//                twice in a day, or every day, refreshes the same finding
//   refreshed    an open finding (new or acknowledged) gets the scan's text
//                and evidence; its triage and feedback are kept
//   reopened     a resolved finding whose condition is back is new again
//   dismissed    stays dismissed, untouched, unless its evidence materially
//                changed (the check's fingerprint): then it is new again
//   resolved     an open finding of a check that ran cleanly and did not find
//                it again is resolved by the scan, marked as auto-resolved;
//                a check that failed resolves nothing
//
// The fingerprint and an AI explanation are kept in the stored evidence but
// never shown as they are: parseEvidence drops them.

export type StoredHit = {
	check: AnyCheck;
	hit: CheckHit;
	text: RenderedText;
	subjects: Subject[];
	window: CheckWindow;
};

export type ReconcileOutcome = {
	raised: number;
	refreshed: number;
	reopened: number;
	suppressed: number;
	resolved: number;
	/** Findings new or materially changed this scan: the ones worth an explanation. */
	fresh: FindingRow[];
};

const OPEN: FindingStatus[] = ["new", "acknowledged"];

/** The finding's key: per environment, check and subject; the subject hashed, as it may hold a name. */
export function checkDedupeKey(databaseConfigId: string, checkId: string, subjectKey: string): string {
	const hash = createHash("sha256").update(subjectKey.trim().toLowerCase()).digest("hex").slice(0, 32);
	return `check:${databaseConfigId}:${checkId}:${hash}`;
}

type StoredCheck = { fingerprint?: string; explanation?: string; [key: string]: unknown };

export function storedCheck(row: Pick<FindingRow, "evidence">): StoredCheck {
	const evidence = row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? (row.evidence as Record<string, unknown>) : {};
	return evidence.check && typeof evidence.check === "object" ? (evidence.check as StoredCheck) : {};
}

/** The summary as shown: the check's text, and the analyst's explanation when there is one. */
export function withExplanation(summary: string, explanation: string | undefined, kind?: CheckKind): string {
	const m = getMessage();
	const heading = kind === "story" ? m.ANALYST_STORY_NARRATIVE_HEADING : m.ANALYST_CHECK_EXPLANATION_HEADING;
	return explanation ? `${summary}\n\n### ${heading}\n${explanation}` : summary;
}

function evidenceOf(stored: StoredHit, extra: { explanation?: string } = {}): EvidenceRef & { check: StoredCheck } {
	const { check, hit, subjects, window } = stored;
	return {
		links: [...check.links(), ...(hit.links ?? [])],
		counts: hit.counts,
		timeRange: { start: window.start.toISOString(), end: window.end.toISOString() },
		subjects: subjects.map((s) => s.alias),
		check: {
			id: check.id,
			remediation: describeCheck(check.id).remediation,
			docs: docsFor(check.id),
			assumptions: hit.assumptions ?? [],
			autoResolved: false,
			fingerprint: hit.fingerprint,
			...(extra.explanation ? { explanation: extra.explanation } : {}),
		},
		...(hit.estimate ? { estimate: hit.estimate } : {}),
		...(stored.text.evidence?.story ? { story: stored.text.evidence.story } : {}),
		...(stored.text.evidence?.drift ? { drift: stored.text.evidence.drift } : {}),
		...(hit.suggestion ? { suggestion: hit.suggestion } : {}),
		...(hit.classification ? { classification: hit.classification } : {}),
	};
}

/** Whether `next` names the same people in the same order as the start of `previous`: an old explanation's aliases still hold. */
function sameAliases(previous: Subject[], next: Subject[]) {
	return next.every((s, i) => previous[i] && previous[i].alias === s.alias && previous[i].key === s.key && previous[i].type === s.type);
}

export async function reconcileFindings(input: {
	organisationId: string;
	databaseConfigId: string;
	kind: CheckKind;
	/** Checks of this kind that ran cleanly and resolve what they no longer find: only their findings may be resolved. */
	ranCleanly: string[];
	hits: StoredHit[];
	now: Date;
}): Promise<ReconcileOutcome> {
	const { organisationId, databaseConfigId, kind, now } = input;
	const out: ReconcileOutcome = { raised: 0, refreshed: 0, reopened: 0, suppressed: 0, resolved: 0, fresh: [] };
	const seen = new Set<string>();

	for (const stored of input.hits) {
		const dedupeKey = checkDedupeKey(databaseConfigId, stored.check.id, stored.hit.subjectKey);
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		const existing = await prisma.analystFinding.findFirst({ where: { organisationId, databaseConfigId, dedupeKey } });
		const severity = stored.hit.severity ?? stored.check.severity;
		const content = {
			title: stored.text.title.slice(0, 300),
			severity,
			confidence: stored.hit.confidence,
		};

		if (!existing) {
			const row = await prisma.analystFinding.create({
				data: {
					organisationId,
					databaseConfigId,
					kind,
					sourceType: "check",
					sourceId: stored.check.id,
					dedupeKey,
					...content,
					summary: stored.text.summary,
					evidence: evidenceOf(stored) as object,
					subjects: stored.subjects as object[],
				},
			});
			out.raised += 1;
			out.fresh.push(row);
			continue;
		}

		const previous = storedCheck(existing);
		const material = previous.fingerprint !== stored.hit.fingerprint;
		if (existing.status === "dismissed" && !material) {
			out.suppressed += 1;
			continue;
		}
		// An explanation survives a refresh while the evidence and the aliases it was written against hold.
		const previousSubjects = parseSubjects(existing.subjects);
		const keepExplanation = !material && typeof previous.explanation === "string" && sameAliases(previousSubjects, stored.subjects);
		const explanation = keepExplanation ? (previous.explanation as string) : undefined;
		const reopen = existing.status === "resolved" || existing.status === "dismissed";
		const data: Record<string, unknown> = {
			...content,
			summary: withExplanation(stored.text.summary, explanation, kind),
			evidence: evidenceOf(stored, { explanation }) as object,
			subjects: (keepExplanation ? previousSubjects : stored.subjects) as object[],
			...(keepExplanation ? {} : { runId: null, provider: null, model: null }),
		};
		if (reopen) {
			data.status = "new";
			data.statusChangedAt = now;
			data.statusByUserId = null;
		}
		await prisma.analystFinding.updateMany({ where: { id: existing.id, databaseConfigId }, data });
		const row = await prisma.analystFinding.findFirst({ where: { id: existing.id, databaseConfigId } });
		if (reopen) out.reopened += 1;
		else out.refreshed += 1;
		if (row && (reopen || material)) out.fresh.push(row);
	}

	// What the checks that ran cleanly did not find again has cleared.
	if (input.ranCleanly.length) {
		const open = await prisma.analystFinding.findMany({
			where: { databaseConfigId, kind, sourceType: "check", sourceId: { in: input.ranCleanly }, status: { in: OPEN } },
			select: { id: true, dedupeKey: true, evidence: true },
			take: 2_000,
		});
		for (const row of open) {
			if (seen.has(row.dedupeKey)) continue;
			const evidence = row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? (row.evidence as Record<string, unknown>) : {};
			const { count } = await prisma.analystFinding.updateMany({
				where: { id: row.id, databaseConfigId, status: { in: OPEN } },
				data: {
					status: "resolved",
					statusChangedAt: now,
					statusByUserId: null,
					evidence: { ...evidence, check: { ...storedCheck(row), autoResolved: true } } as object,
				},
			});
			out.resolved += count;
		}
	}
	return out;
}
