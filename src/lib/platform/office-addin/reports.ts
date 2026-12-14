import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isVerdict, type CheckBasis, type Verdict } from "./check";
import { parseHost } from "./sessions";
import type { OfficeAddinHost } from "@/constants/office-addin";

// SHIELD: Shield360 for Microsoft 365 — "Report a wrong answer".
//
// One record per report, made by reportAnswer() and nothing else, so the
// reviewer case queue can take these over later: each row carries the source
// type "answer_report" and starts "open". The record holds what the check
// said, what the person says it should have said and why (a code), which
// approved sources and which model were involved — and no text: not the
// claim, not the document, not the model's reason (data minimisation). The
// add-in lets the person copy the details to send to a reviewer themselves.

export const ANSWER_REPORT_SOURCE_TYPE = "answer_report";
export const EXPECTED_VERDICTS = ["supported", "unsupported", "contradicted", "unsure"] as const;
export const REASON_CODES = ["wrong_verdict", "wrong_source", "missed_claim", "not_a_claim", "other"] as const;
export const BASES: readonly CheckBasis[] = ["approved_sources", "model_knowledge"];

export type AnswerReport = {
	host: OfficeAddinHost;
	basis: CheckBasis;
	verdict: Verdict;
	expectedVerdict: (typeof EXPECTED_VERDICTS)[number];
	reasonCode: (typeof REASON_CODES)[number];
	sourceIds: string[];
	provider: string;
	model: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,127}$/;
const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

/** A report from a request body: codes and ids only; anything else is ignored. */
export function parseAnswerReport(input: unknown): [string | null, AnswerReport | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.OFFICE_ADDIN_INVALID_BODY, null];
	const body = input as Record<string, unknown>;
	if (!isOneOf(BASES, body.basis)) return [m.OFFICE_ADDIN_INVALID_FIELD("basis"), null];
	if (!isVerdict(body.verdict)) return [m.OFFICE_ADDIN_INVALID_FIELD("verdict"), null];
	if (!isOneOf(EXPECTED_VERDICTS, body.expectedVerdict)) return [m.OFFICE_ADDIN_INVALID_FIELD("expectedVerdict"), null];
	if (!isOneOf(REASON_CODES, body.reasonCode)) return [m.OFFICE_ADDIN_INVALID_FIELD("reasonCode"), null];
	const ids = body.sourceIds ?? [];
	if (!Array.isArray(ids) || ids.length > 20 || !ids.every((id) => typeof id === "string" && UUID.test(id))) return [m.OFFICE_ADDIN_INVALID_FIELD("sourceIds"), null];
	for (const field of ["provider", "model"] as const) {
		const value = body[field] ?? "";
		if (typeof value !== "string" || (value !== "" && !NAME.test(value))) return [m.OFFICE_ADDIN_INVALID_FIELD(field), null];
	}
	return [
		null,
		{
			host: parseHost(body.host),
			basis: body.basis,
			verdict: body.verdict,
			expectedVerdict: body.expectedVerdict,
			reasonCode: body.reasonCode,
			sourceIds: Array.from(new Set(ids as string[])),
			provider: String(body.provider ?? ""),
			model: String(body.model ?? ""),
		},
	];
}

/**
 * Records that an AI answer was reported wrong, in an environment, by a
 * Shield360 user. The one entry point for these records.
 */
export async function reportAnswer(args: { tenantId: string; reporterUserId: string; report: AnswerReport; surface?: string }) {
	return prisma.contentCheckReport.create({
		data: {
			databaseConfigId: args.tenantId,
			reporterUserId: args.reporterUserId,
			sourceType: ANSWER_REPORT_SOURCE_TYPE,
			surface: args.surface || "office_addin",
			...args.report,
		},
		select: { id: true, sourceType: true, status: true, createdAt: true },
	});
}
