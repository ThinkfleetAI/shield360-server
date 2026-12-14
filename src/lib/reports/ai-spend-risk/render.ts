import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import type { ReportModel } from "@/lib/platform/governance/evidence-package/report-model";
import { localDay } from "@/lib/budgets/period";
import type { AiSpendRiskData } from "./types";

// SHIELD: the AI spend & risk report's files: the evidence package's PDF and
// HTML renderers over the report's model, and the file name both carry.

export const AI_SPEND_RISK_FORMATS = ["pdf", "html"] as const;
export type AiSpendRiskFormat = (typeof AI_SPEND_RISK_FORMATS)[number];

export function reportFileName(data: Pick<AiSpendRiskData, "period">, format: AiSpendRiskFormat): string {
	const { period } = data;
	const span = period.kind === "month" ? period.key : `${localDay(period.start, period.zone)}_${localDay(period.end, period.zone)}`;
	return `shield360-ai-spend-risk_${span}.${format}`;
}

export function renderAiSpendRiskHtml(model: ReportModel): string {
	return renderReportHtml(model);
}

export function renderAiSpendRiskPdf(model: ReportModel, generatedAt: Date): Promise<Uint8Array> {
	return renderReportPdf(model, generatedAt);
}
