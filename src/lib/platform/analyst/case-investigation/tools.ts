import { jsonSchema, tool, type Tool } from "ai";
import prisma from "@/lib/prisma";
import type { CaseDetail } from "@/lib/platform/cases/types";
import { revealText, parseSubjects, scrub, type Pseudonymiser } from "../privacy";
import { investigationTools } from "../investigation/tools";
import { appOfAlert } from "../investigation/telemetry";
import { caseReferenceTime, caseText } from "./prompt";
import { CASE_SUGGESTIONS_MAX, type CaseEvidenceSuggestion } from "./types";

// SHIELD: AI investigator — the tools it may call.
//
//   get_evidence_details   the detections and analyst stories linked to the case
//   get_past_cases         closed cases of this environment with the same
//                          subject, rule or source, and how they ended
//   find_related_activity  detections and analyst stories around the same time
//                          that are not linked yet
//   suggest_evidence       notes one of those for a person to link; it changes
//                          nothing, and takes only what the search returned
//
// plus the alert investigation's read-only tools, pointed at the case's
// reference time. The history of "this alert" means nothing for a case, so that
// one is left out.
//
// Every read names the case's environment. Violations and data-protection
// events are not searched: which of those a person may see depends on their
// role, and the same text is shown to everyone who can open the case.

export type CaseToolContext = {
	organisationId: string;
	projectId: string | null;
	databaseConfigId: string;
	contentAllowed: boolean;
	detail: CaseDetail;
	/** The run's candidates, by ref; what suggest_evidence may name. */
	candidates: Map<string, CaseEvidenceSuggestion>;
	suggestions: Map<string, CaseEvidenceSuggestion>;
	seen: { relatedAlerts: number; earlierOccurrences: number; telemetryReads?: number; changes?: number; behaviorFindings?: number; errorIssues?: number; pastCases?: number; related?: number };
};

const HOUR_MS = 3_600_000;
const MAX_LOOKUPS = 20;
const MAX_RESOLUTION = 300;
const MAX_SUMMARY = 240;
const CLOSED = ["resolved", "dismissed"];

const object = (properties: Record<string, unknown>, required: string[] = []) => jsonSchema({ type: "object" as const, properties, required }) as any;

/** A stored finding's text in this run's aliases: its own aliases meant someone only within its own run. */
function findingText(row: { title: string; summary: string; subjects: unknown }, p: Pseudonymiser) {
	const subjects = parseSubjects(row.subjects);
	for (const s of subjects) p.alias(s.type, s.key);
	const read = (text: string, max: number) => caseText(revealText(text, subjects), p, max);
	return { title: read(row.title, 200), summary: read(row.summary, MAX_SUMMARY) };
}

export async function appOfCase(databaseConfigId: string, detail: CaseDetail): Promise<string | null> {
	const refs = detail.evidence.filter((e) => e.kind === "detection").map((e) => e.ref).slice(0, MAX_LOOKUPS);
	if (!refs.length) return null;
	const alerts = await prisma.alertEvent.findMany({ where: { id: { in: refs }, databaseConfigId }, select: { attributes: true } });
	for (const a of alerts) {
		const app = appOfAlert(a.attributes);
		if (app) return app;
	}
	return null;
}

export function caseInvestigationTools(ctx: CaseToolContext, app: string | null, p: Pseudonymiser): Record<string, Tool> {
	const { databaseConfigId, detail } = ctx;
	const at = caseReferenceTime(detail);
	const shared = investigationTools(
		{
			organisationId: ctx.organisationId,
			projectId: ctx.projectId,
			databaseConfigId,
			alert: { id: `case-${detail.id}`, kind: "", dedupeKey: "", firedAt: at },
			app,
			contentAllowed: ctx.contentAllowed,
			seen: ctx.seen,
		},
		p
	);
	delete shared.get_alert_history;

	return {
		...shared,

		get_evidence_details: tool<any, any>({
			description: "The detections and analyst stories linked to this case: what each says, when, and how often. Other evidence is the structured facts already in the brief.",
			inputSchema: object({}),
			execute: async () => {
				const refs = (kind: string) => detail.evidence.filter((e) => e.kind === kind).map((e) => e.ref).slice(0, MAX_LOOKUPS);
				const [detections, stories] = await Promise.all([
					prisma.alertEvent.findMany({
						where: { id: { in: refs("detection") }, databaseConfigId },
						select: { id: true, title: true, severity: true, firedAt: true, lastSeenAt: true, occurrences: true, attributes: true, analystFindingId: true },
					}),
					prisma.analystFinding.findMany({ where: { id: { in: refs("story") }, databaseConfigId }, select: { id: true, title: true, summary: true, subjects: true, severity: true, confidence: true, createdAt: true } }),
				]);
				const analysed = detections.map((d) => d.analystFindingId).filter((id): id is string => !!id);
				const findings = analysed.length ? await prisma.analystFinding.findMany({ where: { id: { in: analysed }, databaseConfigId }, select: { id: true, title: true, summary: true, subjects: true } }) : [];
				const byId = new Map(findings.map((f) => [f.id, f]));
				return {
					success: true,
					detections: detections.map((d) => {
						const finding = d.analystFindingId ? byId.get(d.analystFindingId) : undefined;
						return {
							ref: d.id,
							title: caseText(d.title, p, 200),
							severity: d.severity,
							firedAt: d.firedAt,
							lastSeenAt: d.lastSeenAt,
							occurrences: d.occurrences,
							attributes: scrub(d.attributes ?? {}, p),
							...(finding ? { analystSaid: findingText(finding, p).summary } : {}),
						};
					}),
					stories: stories.map((s) => ({ ref: s.id, ...findingText(s, p), severity: s.severity, confidence: s.confidence, createdAt: s.createdAt })),
				};
			},
		}),

		get_past_cases: tool<any, any>({
			description: "Closed cases in this environment with the same subject, the same detection rule or the same source, most recent first: how each ended, and whether it was the same subject.",
			inputSchema: object({}),
			execute: async () => {
				// Matched on the stored hash: the subject is never unsealed for this.
				const own = await prisma.securityCase.findFirst({ where: { id: detail.id, databaseConfigId }, select: { subjectHash: true } });
				const rows = await prisma.securityCase.findMany({
					where: {
						databaseConfigId,
						id: { not: detail.id },
						status: { in: CLOSED },
						OR: [
							...(own?.subjectHash ? [{ subjectHash: own.subjectHash }] : []),
							...(detail.detectionRuleId ? [{ detectionRuleId: detail.detectionRuleId }] : []),
							{ source: detail.source },
						],
					},
					select: { severity: true, status: true, dismissReason: true, resolution: true, source: true, subjectHash: true, detectionRuleId: true, createdAt: true, closedAt: true },
					orderBy: { closedAt: "desc" },
					take: 100,
				});
				const relevant = rows
					.map((r) => ({ ...r, sameSubject: !!own?.subjectHash && r.subjectHash === own.subjectHash, sameRule: !!detail.detectionRuleId && r.detectionRuleId === detail.detectionRuleId }))
					.sort((a, b) => Number(b.sameSubject) - Number(a.sameSubject) || Number(b.sameRule) - Number(a.sameRule))
					.slice(0, 10);
				ctx.seen.pastCases = relevant.length;
				return {
					success: true,
					cases: relevant.map((r) => ({
						severity: r.severity,
						status: r.status,
						dismissReason: r.dismissReason,
						source: r.source,
						sameSubject: r.sameSubject,
						sameRule: r.sameRule,
						openedAt: r.createdAt,
						closedAt: r.closedAt,
						resolution: r.resolution ? caseText(r.resolution, p, MAX_RESOLUTION) : "",
					})),
				};
			},
		}),

		find_related_activity: tool<any, any>({
			description: "Detections and analyst stories in this environment around the case's reference time that are not linked to it yet. Pass a ref to suggest_evidence to propose linking one.",
			inputSchema: object({ hours: { type: "number", description: "Hours either side of the reference time. Defaults to 24, at most 168." } }),
			execute: async (params: any) => {
				const asked = Number(params?.hours);
				const hours = Number.isFinite(asked) && asked > 0 ? Math.min(Math.round(asked), 168) : 24;
				const from = new Date(at.getTime() - hours * HOUR_MS);
				const to = new Date(at.getTime() + hours * HOUR_MS);
				const linked = new Set(detail.evidence.map((e) => e.ref));
				const [detections, stories] = await Promise.all([
					prisma.alertEvent.findMany({
						where: { databaseConfigId, kind: "detection.match", firedAt: { gte: from, lte: to } },
						select: { id: true, title: true, severity: true, firedAt: true, occurrences: true },
						orderBy: { firedAt: "desc" },
						take: 20,
					}),
					prisma.analystFinding.findMany({
						where: { databaseConfigId, kind: "story", createdAt: { gte: from, lte: to } },
						select: { id: true, title: true, summary: true, subjects: true, severity: true, createdAt: true },
						orderBy: { createdAt: "desc" },
						take: 20,
					}),
				]);
				const found = [
					...detections
						.filter((d) => !linked.has(d.id))
						.map((d) => ({ kind: "detection" as const, ref: d.id, title: caseText(d.title, p, 200), severity: d.severity, occurredAt: d.firedAt.toISOString(), occurrences: d.occurrences })),
					...stories
						.filter((s) => !linked.has(s.id))
						.map((s) => {
							const text = findingText(s, p);
							return { kind: "story" as const, ref: s.id, title: text.title, summary: text.summary, severity: s.severity, occurredAt: s.createdAt.toISOString() };
						}),
				];
				for (const f of found) ctx.candidates.set(f.ref, { kind: f.kind, ref: f.ref, label: f.title, occurredAt: f.occurredAt });
				ctx.seen.related = found.length;
				return { success: true, window: { from, to }, activity: found };
			},
		}),

		suggest_evidence: tool<any, any>({
			description: "Propose linking one item find_related_activity returned. It changes nothing: a person decides. Any ref that search did not return is refused.",
			inputSchema: object({ ref: { type: "string", description: "The ref of an item find_related_activity returned." } }, ["ref"]),
			execute: async (params: any) => {
				const candidate = typeof params?.ref === "string" ? ctx.candidates.get(params.ref) : undefined;
				if (!candidate) return { success: false, error: "Only an item find_related_activity returned can be suggested." };
				if (ctx.suggestions.size >= CASE_SUGGESTIONS_MAX) return { success: false, error: "No more suggestions can be added." };
				ctx.suggestions.set(candidate.ref, candidate);
				return { success: true };
			},
		}),
	};
}
