// SHIELD: AI system impact assessments — one assessment as a report, and the
// assessments as evidence. Pure.
//
// A single assessment is laid out as the evidence package's report model
// (evidence-package/report-model.ts), so the same two renderers draw it: one
// self-contained HTML page and a PDF to file. The evidence package carries
// every version live during its period as JSON and CSV, and a section of its
// report.

import getMessage from "@/constants/messages";
import { controlsCsvField } from "@/lib/platform/governance/controls/csv";
import type { ReportCell, ReportModel, ReportSection } from "@/lib/platform/governance/evidence-package/report-model";
import { personName, reportDay, reportTimestamp } from "@/lib/platform/governance/report-format";
import { vendorName } from "@/lib/platform/governance/inventory/display";
import type { AssessmentWithEvents } from "./records";
import type { AssessmentDetail, AssessmentSummary, AssessmentView, ImpactFact } from "./types";

const DAY_MS = 86_400_000;

/** One fact in a line: what it says, from where. Counts only. */
export function factSummary(fact: ImpactFact): string {
	const m = getMessage();
	if (!fact.available || !fact.data) return m.IMPACT_FACT_UNAVAILABLE;
	switch (fact.id) {
		case "usage": {
			const d = fact.data as NonNullable<ImpactFact<"usage">["data"]>;
			const teams = d.usersByTeam.map((t) => `${t.team === "other" ? m.IMPACT_OTHER_TEAMS : t.team} ${t.users}`).join(", ");
			return m.IMPACT_FACT_USAGE(d.users, teams, d.machines, d.requests + d.responses + d.calls, d.active);
		}
		case "data_protection": {
			const d = fact.data as NonNullable<ImpactFact<"data_protection">["data"]>;
			return m.IMPACT_FACT_DATA(d.events, d.blocked + d.masked, d.sentAnyway, d.kinds.map((k) => k.kind).join(", "));
		}
		case "prompt_injection": {
			const d = fact.data as NonNullable<ImpactFact<"prompt_injection">["data"]>;
			return m.IMPACT_FACT_INJECTION(d.detections, d.blocked, d.notEnforceable);
		}
		case "models": {
			const d = fact.data as NonNullable<ImpactFact<"models">["data"]>;
			return m.IMPACT_FACT_MODELS(d.models.map((x) => x.name).join(", "), d.vendors.map((x) => vendorName(x.name)).join(", "));
		}
		case "agent_access": {
			const d = fact.data as NonNullable<ImpactFact<"agent_access">["data"]>;
			if (d.applicable && d.direct) return m.IMPACT_FACT_ACCESS_DIRECT(d.tools);
			return d.applicable ? m.IMPACT_FACT_ACCESS(d.grants, d.tools, d.unusedGrants, d.unusedTools, d.idle) : m.IMPACT_FACT_NOT_APPLICABLE;
		}
		case "evaluations": {
			const d = fact.data as NonNullable<ImpactFact<"evaluations">["data"]>;
			return d.applicable ? m.IMPACT_FACT_EVALUATIONS(d.runs, d.flagged) : m.IMPACT_FACT_NOT_APPLICABLE;
		}
		case "risks": {
			const d = fact.data as NonNullable<ImpactFact<"risks">["data"]>;
			return m.IMPACT_FACT_RISKS(d.risks.length, d.risks.filter((r) => r.status === "open" || r.status === "treating").length, d.findings.length);
		}
		case "decision": {
			const d = fact.data as NonNullable<ImpactFact<"decision">["data"]>;
			return m.IMPACT_FACT_DECISION(m.INVENTORY_STATUS_LABELS[d.status] || d.status, d.riskRating ? m.INVENTORY_RISK_LABELS[d.riskRating] || d.riskRating : "", d.hasOwner);
		}
	}
	return "";
}

const RESIDUAL_TONE: Record<string, "good" | "warn" | "bad"> = { low: "good", medium: "warn", high: "bad" };

const label = (map: Record<string, string>, key: string | null | undefined) => (key ? map[key] || key : "");

/** A single assessment as the shared report model: one HTML page and one PDF. */
/** `names`: display names of the people who took steps, by user id (none for an Auditor). */
export function assessmentReport(a: AssessmentDetail, environment: string, generatedAt: Date, names: Record<string, string> = {}): ReportModel {
	const m = getMessage();
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const text = (value: string) => value || m.IMPACT_REPORT_NOT_RECORDED;
	const facts = a.facts?.facts ?? [];
	const harmRows: ReportCell[][] = a.harms.map((h) => [
		label(m.IMPACT_HARM_LABELS, h.category),
		h.likelihood,
		h.severity,
		h.likelihood * h.severity,
		{ text: label(m.IMPACT_RESIDUAL_LABELS, h.residual), tone: RESIDUAL_TONE[h.residual] ?? "neutral" },
		h.notes,
	]);
	const status = label(m.IMPACT_STATUS_LABELS, a.status);
	return {
		title: m.IMPACT_REPORT_TITLE(a.assetName || a.assetKey, a.version),
		subtitle: m.IMPACT_REPORT_SUBTITLE(status, reportDay(a.facts?.period.from), reportDay(a.facts?.period.to)),
		notice: { title: m.IMPACT_REPORT_NOTICE_TITLE, text: m.IMPACT_REPORT_NOTICE },
		details: [
			{ label: m.IMPACT_REPORT_ASSET, value: a.assetName || a.assetKey },
			{ label: m.IMPACT_REPORT_TYPE, value: label(m.INVENTORY_TYPE_LABELS, a.assetType) },
			{ label: m.EVIDENCE_REPORT_ENVIRONMENT, value: environment },
			{ label: m.IMPACT_REPORT_VERSION, value: String(a.version) },
			{ label: m.IMPACT_REPORT_STATUS, value: status, tone: a.status === "approved" ? (a.overdue ? "bad" : "good") : "neutral" },
			{ label: m.IMPACT_REPORT_FACTS_AT, value: a.factsFrozenAt ? m.IMPACT_REPORT_FROZEN(reportTimestamp(a.factsFrozenAt)) : reportTimestamp(a.factsAt) },
			...(a.approvedAt ? [{ label: m.IMPACT_REPORT_APPROVED, value: `${reportTimestamp(a.approvedAt)}${a.approvedByUserId ? ` (${m.EVIDENCE_REPORT_USER(personName(a.approvedByUserId, names))})` : ""}` }] : []),
			...(a.nextReviewDate ? [{ label: m.IMPACT_REPORT_NEXT_REVIEW, value: a.overdue ? m.IMPACT_OVERDUE_SINCE(reportDay(a.nextReviewDate)) : reportDay(a.nextReviewDate), tone: a.overdue ? ("bad" as const) : undefined }] : []),
			{ label: m.EVIDENCE_REPORT_GENERATED, value: reportTimestamp(generatedAt) },
		],
		packageId: a.id,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.IMPACT_REPORT_FOOTER(a.id, a.version),
		sections: [
			section({
				id: "facts",
				title: m.IMPACT_SECTION_FACTS,
				summary: a.facts ? m.IMPACT_REPORT_FACTS_SUMMARY(a.facts.period.days, a.facts.period.from, a.facts.period.to) : m.IMPACT_REPORT_NOT_RECORDED,
				table: {
					headers: m.IMPACT_REPORT_FACT_HEADERS,
					widths: [1.6, 5, 1.6],
					rows: facts.map((f) => [m.IMPACT_FACT_LABELS[f.id] || f.id, factSummary(f), label(m.IMPACT_FACT_SOURCE_LABELS, f.source)]),
					truncated: null,
				},
				footnote: m.IMPACT_REPORT_FACTS_NOTE,
			}),
			section({ id: "purpose", title: m.IMPACT_SECTION_PURPOSE, summary: text(a.purpose), footnote: a.context ? `${m.IMPACT_FIELD_CONTEXT}: ${a.context}` : null }),
			section({
				id: "affected",
				title: m.IMPACT_SECTION_AFFECTED,
				summary: a.affectedGroups.length ? a.affectedGroups.map((g) => label(m.IMPACT_AFFECTED_LABELS, g)).join(", ") : m.IMPACT_REPORT_NOT_RECORDED,
				footnote: a.affectedNotes || null,
			}),
			section({
				id: "harms",
				title: m.IMPACT_SECTION_HARMS,
				summary: m.IMPACT_REPORT_HARMS_SUMMARY(a.harms.length, a.harms.filter((h) => h.residual === "high").length),
				table: { headers: m.IMPACT_REPORT_HARM_HEADERS, widths: [1.8, 1, 1, 0.8, 1.1, 4], rows: harmRows, truncated: null },
			}),
			section({
				id: "mitigations",
				title: m.IMPACT_SECTION_MITIGATIONS,
				summary: a.mitigationNotes || (a.mitigations.length ? null : m.IMPACT_REPORT_NOT_RECORDED),
				list: a.mitigations.length ? a.mitigations.map((x) => m.IMPACT_MITIGATION_TEXT(x.kind, x.kind === "guard" ? label(m.IMPACT_GUARD_LABELS, x.ref) : x.ref)) : null,
			}),
			section({
				id: "judgement",
				title: m.IMPACT_SECTION_JUDGEMENT,
				table: {
					headers: m.IMPACT_REPORT_JUDGEMENT_HEADERS,
					widths: [1.6, 1.6, 4.6],
					rows: [
						[m.IMPACT_SECTION_NAMES.residualRisk, { text: label(m.IMPACT_RESIDUAL_LABELS, a.residualRisk) || m.IMPACT_REPORT_NOT_RECORDED, tone: RESIDUAL_TONE[a.residualRisk ?? ""] ?? "neutral" }, a.residualNotes],
						[m.IMPACT_SECTION_NAMES.oversight, label(m.IMPACT_OVERSIGHT_LABELS, a.oversight) || m.IMPACT_REPORT_NOT_RECORDED, a.oversightNotes],
						[m.IMPACT_SECTION_NAMES.societalImpact, label(m.IMPACT_SOCIETAL_LABELS, a.societalImpact) || m.IMPACT_REPORT_NOT_RECORDED, a.societalNotes],
						[m.IMPACT_SECTION_NAMES.decision, label(m.IMPACT_DECISION_LABELS, a.decision) || m.IMPACT_REPORT_NOT_RECORDED, a.decisionNotes],
					],
					truncated: null,
				},
			}),
			section({
				id: "history",
				title: m.IMPACT_SECTION_HISTORY,
				table: {
					headers: m.IMPACT_REPORT_HISTORY_HEADERS,
					widths: [2.2, 1.6, 2.4, 2],
					rows: a.events.map((e) => [
						reportTimestamp(e.at),
						label(m.IMPACT_EVENT_LABELS, e.action),
						e.fromStatus && e.fromStatus !== e.toStatus ? `${label(m.IMPACT_STATUS_LABELS, e.fromStatus)} → ${label(m.IMPACT_STATUS_LABELS, e.toStatus)}` : label(m.IMPACT_STATUS_LABELS, e.toStatus),
						e.actorUserId ? personName(e.actorUserId, names) : "",
					]),
					truncated: null,
				},
				footnote: m.IMPACT_REPORT_VERSIONS(a.versions.length),
			}),
		],
	};
}

// ---------------------------------------------------------------- evidence packages

export type AssessmentsForPeriod = { from: string; to: string; summary: AssessmentSummary | null; assessments: AssessmentWithEvents[] };

/** Every version live at some point in the period: started by its end, and not superseded before it began. */
export function assessmentsForPeriod(rows: AssessmentWithEvents[], from: string, to: string, summary: AssessmentSummary | null): AssessmentsForPeriod {
	const start = Date.parse(`${from}T00:00:00.000Z`);
	const end = Date.parse(`${to}T00:00:00.000Z`) + DAY_MS;
	const assessments = rows.filter((a) => Date.parse(a.createdAt) < end && (!a.supersededAt || Date.parse(a.supersededAt) >= start));
	return { from, to, summary, assessments };
}

export function assessmentsCsv(period: AssessmentsForPeriod): string {
	const header = [
		"assessment_id",
		"asset_key",
		"asset_name",
		"asset_type",
		"version",
		"status",
		"overdue",
		"period_days",
		"facts_frozen_at",
		"affected_groups",
		"harms",
		"mitigations",
		"residual_risk",
		"oversight",
		"societal_impact",
		"decision",
		"created_by_user_id",
		"submitted_at",
		"approved_by_user_id",
		"approved_at",
		"next_review_date",
		"superseded_at",
		"risk_ids",
		"created_at",
		"steps",
	];
	const rows = period.assessments.map((a: AssessmentView & { events: AssessmentWithEvents["events"] }) => [
		a.id,
		a.assetKey,
		a.assetName,
		a.assetType,
		a.version,
		a.status,
		a.overdue ? "yes" : "no",
		a.periodDays,
		a.factsFrozenAt ?? "",
		a.affectedGroups.join("; "),
		a.harms.map((h) => `${h.category} L${h.likelihood} S${h.severity} ${h.residual}`).join("; "),
		a.mitigations.map((x) => `${x.kind} ${x.ref}`).join("; "),
		a.residualRisk ?? "",
		a.oversight ?? "",
		a.societalImpact ?? "",
		a.decision ?? "",
		a.createdByUserId ?? "",
		a.submittedAt ?? "",
		a.approvedByUserId ?? "",
		a.approvedAt ?? "",
		a.nextReviewDate ?? "",
		a.supersededAt ?? "",
		a.riskIds.join("; "),
		a.createdAt,
		a.events.map((e) => `${e.at} ${e.action} ${e.fromStatus ?? "-"}>${e.toStatus}${e.actorUserId ? ` by ${e.actorUserId}` : ""}`).join("; "),
	]);
	// BOM, so Excel reads the file as UTF-8 rather than the local code page.
	return "﻿" + [header, ...rows].map((row) => row.map((cell) => controlsCsvField(cell)).join(",")).join("\r\n") + "\r\n";
}
