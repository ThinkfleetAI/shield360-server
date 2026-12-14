import { randomUUID } from "crypto";
import { organisationOfConfig, writeAuditEvent } from "@/lib/audit/record";

// SHIELD: Copilot integration — "Report a wrong answer".
//
// Deliberately minimal: one exported function, records with the source type
// `answer_report`, kept as audit events (codes only — never the answer, the
// question or a note, which may carry personal data). The reviewer case queue
// can take these over by replacing the body of recordAnswerReport; callers
// (the Copilot agent here, the Office add-in later) keep the same call.

export const ANSWER_REPORT_SOURCE = "answer_report" as const;
export const ANSWER_REPORT_REASONS = ["wrong", "unsupported", "outdated", "harmful", "other"] as const;
export type AnswerReportReason = (typeof ANSWER_REPORT_REASONS)[number];
export const ANSWER_REPORT_SURFACES = ["copilot", "office"] as const;
export type AnswerReportSurface = (typeof ANSWER_REPORT_SURFACES)[number];

export const isAnswerReportReason = (v: unknown): v is AnswerReportReason => typeof v === "string" && (ANSWER_REPORT_REASONS as readonly string[]).includes(v);

export type AnswerReport = {
	tenantId: string;
	/** The person reporting, when known (OAuth); null for an agent token. */
	reporterUserId: string | null;
	agentId: string | null;
	surface: AnswerReportSurface;
	reason: AnswerReportReason;
	/** The verdict "Check this answer" gave, if the report follows one. */
	verdict?: string | null;
};

export type AnswerReportRecord = { id: string; source: typeof ANSWER_REPORT_SOURCE; reason: AnswerReportReason; createdAt: string };

export async function recordAnswerReport(report: AnswerReport, now = new Date()): Promise<AnswerReportRecord> {
	const id = randomUUID();
	const organisationId = await organisationOfConfig(report.tenantId).catch(() => undefined);
	await writeAuditEvent(
		{
			category: "change",
			action: "answer_report.create",
			outcome: "success",
			targetType: ANSWER_REPORT_SOURCE,
			targetId: id,
			metadata: {
				source: ANSWER_REPORT_SOURCE,
				surface: report.surface,
				reason: report.reason,
				verdict: report.verdict ? String(report.verdict).slice(0, 40) : undefined,
				agentId: report.agentId ?? undefined,
			},
		},
		report.reporterUserId
			? { actorType: "user", actorId: report.reporterUserId, organisationId, databaseConfigId: report.tenantId }
			: { actorType: "system", actorId: report.agentId ?? undefined, organisationId, databaseConfigId: report.tenantId }
	);
	return { id, source: ANSWER_REPORT_SOURCE, reason: report.reason, createdAt: now.toISOString() };
}
