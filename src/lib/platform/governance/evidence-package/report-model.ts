import getMessage from "@/constants/messages";
import { auditActionLabel, environmentName, reportDay, reportTimestamp } from "@/lib/platform/governance/report-format";
import type { ReportInput } from "./report";

// SHIELD: evidence packages — the report as structured content, built once
// and drawn twice: as report.html (report.ts) and as report.pdf
// (report-pdf.ts). Both renderers take this model and nothing else, so the
// two files say the same things in the same order, and the tables are cut
// at the same row limits. Every string in it is plain text: each renderer
// escapes or draws it as text itself.

/** How a cell's status reads. Each renderer shows the label as text; the PDF adds a colour beside it, never in place of it. */
export type ReportTone = "good" | "warn" | "bad" | "neutral";

export type ReportCell = string | number | { text: string; tone: ReportTone };

export type ReportTable = {
	headers: string[];
	/** Relative column widths, for a renderer that lays out its own columns. */
	widths: number[];
	rows: ReportCell[][];
	/** Set when rows were left out: a sentence naming the file that holds them all. */
	truncated: string | null;
};

export type ReportSection = {
	id: string;
	title: string;
	summary: string | null;
	table: ReportTable | null;
	/** File names, shown as code. */
	list: string[] | null;
	footnote: string | null;
};

export type ReportModel = {
	title: string;
	subtitle: string;
	notice: { title: string; text: string };
	/** The cover's facts: package, organisation, environment, framework, period, generated, signature. */
	details: { label: string; value: string; tone?: ReportTone }[];
	packageId: string;
	signature: { signed: boolean; keyId: string | null; text: string };
	sections: ReportSection[];
	/** SHIELD: impact assessments — the PDF's page footer for a report that is not an evidence package. */
	footer?: string;
	/** SHIELD: the line above the title on the cover, for a report that is not an evidence package. */
	kicker?: string;
};

/** The most rows a report table shows; the JSON and CSV files beside it hold every row. */
export const REPORT_ROW_LIMITS = { risks: 200, findings: 500, internalAudits: 500, managementReviews: 200, auditActions: 100, intake: 500, impactAssessments: 500, transports: 500 } as const;

export const cellText = (cell: ReportCell): string => (typeof cell === "object" ? cell.text : String(cell ?? ""));

const CONTROL_TONES: Record<string, ReportTone> = { met: "good", gap: "bad", no_evidence: "warn", not_applicable: "neutral" };
const LEVEL_TONES: Record<string, ReportTone> = { critical: "bad", high: "bad", medium: "warn", low: "neutral" };

function capped<T>(rows: T[], limit: number, file: string): { rows: T[]; truncated: string | null } {
	if (rows.length <= limit) return { rows, truncated: null };
	return { rows: rows.slice(0, limit), truncated: getMessage().EVIDENCE_REPORT_ROWS_SHOWN(limit, rows.length, file) };
}

/** SHIELD: the coverage and source lines of an attestable framework (NIST AI RMF, ISO/IEC 42001); null when it has neither. */
function controlsFootnote(controls: ReportInput["controls"]): string | null {
	if (!controls) return null;
	const m = getMessage();
	const c = controls.coverage;
	const lines = [
		c ? m.CONTROLS_COVERAGE(controls.id, c.withStatus, c.controls, c.observed, c.attestedOnly) : "",
		c ? m.CONTROLS_COVERAGE_DECIDED(controls.id, c.decided, c.controls, c.notApplicable, c.partial) : "",
		controls.source ? `${m.CONTROLS_SOURCE(controls.source.document, controls.source.title, controls.source.published)} ${controls.source.url}` : "",
	].filter(Boolean);
	return lines.length ? lines.join(" ") : null;
}

export function buildReportModel(input: ReportInput): ReportModel {
	const m = getMessage();
	const history = new Map((input.history?.controls ?? []).map((c) => [c.controlId, c.summary]));
	const soa = new Map(input.soa.map((e) => [e.controlId, e]));
	const summary = input.controls?.summary;
	const signatureText = input.signed ? m.EVIDENCE_REPORT_SIGNED(input.keyId ?? "") : m.EVIDENCE_REPORT_UNSIGNED;
	// Prose names the environment; its id stays in the manifest.
	const environment = environmentName(input.environment.projectName, input.environment.name) || input.environment.databaseConfigId;
	// The person who generated it, by name; their id stays in the manifest.
	const generatedBy = input.generatedByUserId ? input.generatedByName || m.FINDING_PERSON_UNRESOLVED : "";

	const controlRows: ReportCell[][] = (input.controls?.controls ?? []).map((c) => {
		const h = history.get(c.controlId);
		const entry = soa.get(c.controlId);
		// A control that does not apply was never meant to be met, so it shows
		// no percentage: "0%" would read as a control that failed every day.
		const notApplicable =
			c.status === "not_applicable" || entry?.applicability === "not_applicable" || Boolean(h && h.recorded > 0 && h.notApplicable === h.recorded);
		return [
			c.controlId,
			c.title,
			{ text: m.CONTROLS_STATUS_LABELS[c.status] ?? c.status, tone: CONTROL_TONES[c.status] ?? "neutral" },
			entry ? m.EVIDENCE_REPORT_APPLICABILITY[entry.applicability] ?? entry.applicability : "",
			h ? (notApplicable ? m.EVIDENCE_REPORT_NOT_APPLICABLE_PERCENT : `${h.metPercent}%`) : "",
			h ? h.gap : "",
			h ? h.notRecorded : "",
		];
	});

	const risks = capped(input.risks.rows, REPORT_ROW_LIMITS.risks, "risk-register.csv");
	const findings = capped(input.findings.rows, REPORT_ROW_LIMITS.findings, "findings.csv");
	const audits = capped(input.internalAudits, REPORT_ROW_LIMITS.internalAudits, "internal-audits.csv");
	const reviews = capped(input.managementReviews, REPORT_ROW_LIMITS.managementReviews, "management-reviews.csv");
	// SHIELD: one row per label: two actions that read the same ("risk.update" and
	// "governance.risks.update" are both "Updated a risk") are counted together.
	const byLabel = new Map<string, number>();
	for (const a of input.audit.actions) byLabel.set(auditActionLabel(a.action), (byLabel.get(auditActionLabel(a.action)) ?? 0) + a.count);
	const labelled = Array.from(byLabel.entries())
		.map(([label, count]) => ({ label, count }))
		.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
	const actions = capped(labelled, REPORT_ROW_LIMITS.auditActions, "audit-log-summary.json");
	// SHIELD: AI requests and approvals.
	const intake = capped(input.intake.rows, REPORT_ROW_LIMITS.intake, "ai-requests.csv");
	// SHIELD: AI system impact assessments.
	const impact = capped(input.impactAssessments?.rows ?? [], REPORT_ROW_LIMITS.impactAssessments, "impact-assessments.csv");
	const coverage = input.impactAssessments?.summary ?? null;
	// SHIELD: transports.
	const transports = capped(input.transports?.rows ?? [], REPORT_ROW_LIMITS.transports, "transports.csv");
	const transportSummary = input.transports?.summary ?? null;

	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });

	return {
		title: m.EVIDENCE_REPORT_TITLE(input.framework.name),
		subtitle: m.EVIDENCE_REPORT_SUBTITLE(input.period.from, input.period.to),
		notice: { title: m.EVIDENCE_NOT_CERTIFICATION_TITLE, text: `${m.EVIDENCE_NOT_CERTIFICATION} ${input.disclaimer}` },
		details: [
			{ label: m.EVIDENCE_REPORT_PACKAGE, value: input.packageId },
			...(input.environment.organisationName ? [{ label: m.EVIDENCE_REPORT_ORGANISATION, value: input.environment.organisationName }] : []),
			{ label: m.EVIDENCE_REPORT_ENVIRONMENT, value: environment },
			{ label: m.EVIDENCE_REPORT_FRAMEWORK, value: `${input.framework.name} ${input.framework.version}` },
			{ label: m.EVIDENCE_REPORT_PERIOD, value: m.EVIDENCE_PERIOD(input.period.from, input.period.to) },
			{ label: m.EVIDENCE_REPORT_GENERATED, value: `${reportTimestamp(input.generatedAt)}${generatedBy ? ` (${m.EVIDENCE_REPORT_USER(generatedBy)})` : ""}` },
			{ label: m.EVIDENCE_REPORT_SIGNATURE, value: signatureText, tone: input.signed ? "good" : "warn" },
		],
		packageId: input.packageId,
		signature: { signed: input.signed, keyId: input.keyId, text: signatureText },
		sections: [
			section({
				id: "controls",
				title: m.EVIDENCE_REPORT_CONTROLS,
				summary: summary ? m.EVIDENCE_REPORT_CONTROLS_SUMMARY(summary.total, summary.met, summary.gap, summary.no_evidence, summary.not_applicable) : null,
				table: { headers: m.EVIDENCE_REPORT_CONTROL_HEADERS, widths: [1.1, 3.2, 1.2, 1.3, 0.8, 0.8, 1], rows: controlRows, truncated: null },
				// SHIELD: how completely an attestable framework is covered, and where its controls come from.
				footnote: controlsFootnote(input.controls),
			}),
			section({
				id: "risks",
				title: m.EVIDENCE_REPORT_RISKS,
				summary: m.EVIDENCE_REPORT_RISKS_SUMMARY(input.risks.total, input.risks.open, input.risks.highOrCritical, input.risks.unowned),
				table: {
					headers: m.EVIDENCE_REPORT_RISK_HEADERS,
					widths: [4.4, 1.1, 1.3, 1.8, 0.8],
					rows: risks.rows.map((r) => [
						r.title,
						{ text: m.RISK_LEVEL_LABELS[r.level] ?? r.level, tone: LEVEL_TONES[r.level] ?? "neutral" },
						m.RISK_STATUS_LABELS[r.status] ?? r.status,
						r.owner,
						r.score,
					]),
					truncated: risks.truncated,
				},
			}),
			section({
				id: "findings",
				title: m.EVIDENCE_REPORT_FINDINGS,
				summary: m.EVIDENCE_REPORT_FINDINGS_SUMMARY(
					input.findings.summary.opened,
					input.findings.summary.closed,
					input.findings.summary.openAtEnd,
					input.findings.summary.overdueAtEnd,
					input.findings.summary.acceptedAtEnd
				),
				table: {
					headers: m.EVIDENCE_REPORT_FINDING_HEADERS,
					widths: [3, 1.1, 1.5, 1.4, 1.3, 1.1, 1.1, 1.1],
					rows: findings.rows.map((f) => [
						f.title,
						{ text: m.FINDING_SEVERITY_LABELS[f.severity] ?? f.severity, tone: LEVEL_TONES[f.severity] ?? "neutral" },
						{
							text: `${m.FINDING_STATUS_LABELS[f.status] ?? f.status}${f.overdue ? ` (${m.EVIDENCE_REPORT_FINDING_OVERDUE})` : ""}`,
							tone: f.overdue ? "bad" : f.status === "closed" ? "good" : "neutral",
						},
						f.owner,
						f.controls,
						reportDay(f.opened),
						reportDay(f.dueDate),
						reportDay(f.closed),
					]),
					truncated: findings.truncated,
				},
			}),
			section({
				id: "internal-audits",
				title: m.EVIDENCE_REPORT_INTERNAL_AUDITS,
				summary: m.EVIDENCE_REPORT_INTERNAL_AUDITS_SUMMARY(input.internalAudits.length, input.internalAudits.filter((a) => a.status === "reported").length),
				table: {
					headers: m.EVIDENCE_REPORT_INTERNAL_AUDIT_HEADERS,
					widths: [2.4, 1.6, 1.1, 1.1, 0.9, 0.9, 0.9, 0.9, 1.1, 1.1],
					rows: audits.rows.map((a) => [
						a.title,
						m.CONTROLS_FRAMEWORK_LABELS[a.framework] ?? a.framework,
						reportDay(a.plannedDate),
						{ text: m.AUDIT_STATUS_LABELS[a.status] ?? a.status, tone: a.status === "reported" ? "good" : "neutral" },
						a.controls,
						a.conclusions.conforms ?? 0,
						a.conclusions.minor_nc ?? 0,
						a.conclusions.major_nc ?? 0,
						a.conclusions.observation ?? 0,
						reportDay(a.reportedAt),
					]),
					truncated: audits.truncated,
				},
			}),
			section({
				id: "management-reviews",
				title: m.EVIDENCE_REPORT_MANAGEMENT_REVIEWS,
				summary: m.EVIDENCE_REPORT_MANAGEMENT_REVIEWS_SUMMARY(input.managementReviews.length, input.managementReviews.filter((r) => r.status === "signed_off").length),
				table: {
					headers: m.EVIDENCE_REPORT_MANAGEMENT_REVIEW_HEADERS,
					widths: [2.4, 1.1, 1.8, 1.1, 0.9, 1.9, 1.1],
					rows: reviews.rows.map((r) => [
						r.title,
						reportDay(r.meetingDate),
						r.period,
						{ text: m.REVIEW_STATUS_LABELS[r.status] ?? r.status, tone: r.status === "signed_off" ? "good" : "neutral" },
						r.attendees,
						m.EVIDENCE_REPORT_REVIEW_ACTIONS(r.actions.total, r.actions.done, r.actions.open, r.actions.overdue),
						reportDay(r.signedOffAt),
					]),
					truncated: reviews.truncated,
				},
			}),
			// SHIELD: AI requests and approvals over the period (intake/period.ts).
			section({
				id: "ai-requests",
				title: m.EVIDENCE_REPORT_INTAKE,
				summary: m.EVIDENCE_REPORT_INTAKE_SUMMARY(
					input.intake.summary.submitted,
					input.intake.summary.approved,
					input.intake.summary.rejected,
					input.intake.summary.openAtEnd,
					input.intake.summary.overdueAtEnd
				),
				table: {
					headers: m.EVIDENCE_REPORT_INTAKE_HEADERS,
					widths: [2.6, 1.2, 1.5, 1.1, 1.1, 1.1, 1.1, 2.3],
					rows: intake.rows.map((r) => [
						r.name,
						m.INVENTORY_TYPE_LABELS[r.type] ?? r.type,
						{
							text: `${m.INTAKE_STATUS_LABELS[r.status] ?? r.status}${r.overdue ? ` (${m.EVIDENCE_REPORT_FINDING_OVERDUE})` : ""}`,
							tone: r.overdue ? "bad" : r.status === "approved" ? "good" : r.status === "rejected" ? "warn" : "neutral",
						},
						r.riskRating ? { text: m.INVENTORY_RISK_LABELS[r.riskRating] ?? r.riskRating, tone: LEVEL_TONES[r.riskRating] ?? "neutral" } : "",
						reportDay(r.submitted),
						reportDay(r.decided),
						reportDay(r.expires),
						r.effects,
					]),
					truncated: intake.truncated,
				},
			}),
			// SHIELD: AI system impact assessments.
			section({
				id: "impact-assessments",
				title: m.EVIDENCE_REPORT_IMPACT,
				summary: coverage ? m.EVIDENCE_REPORT_IMPACT_SUMMARY(coverage.inScope, coverage.assessed, coverage.overdue, coverage.missing, coverage.inReview) : null,
				table: {
					headers: m.EVIDENCE_REPORT_IMPACT_HEADERS,
					widths: [2.6, 0.8, 1.6, 1.2, 1.8, 1.1, 1.2],
					rows: impact.rows.map((a) => [
						a.asset,
						a.version,
						{ text: `${m.IMPACT_STATUS_LABELS[a.status] ?? a.status}${a.overdue ? ` (${m.IMPACT_OVERDUE})` : ""}`, tone: a.overdue ? "bad" : a.status === "approved" ? "good" : "neutral" },
						a.residualRisk ? m.IMPACT_RESIDUAL_LABELS[a.residualRisk] ?? a.residualRisk : "",
						a.decision ? m.IMPACT_DECISION_LABELS[a.decision] ?? a.decision : "",
						reportDay(a.approved),
						reportDay(a.nextReview),
					]),
					truncated: impact.truncated,
				},
			}),
			// SHIELD: transports (ISO/IEC 42001 A.6.2.5).
			section({
				id: "transports",
				title: m.EVIDENCE_REPORT_TRANSPORTS,
				summary: transportSummary
					? m.EVIDENCE_REPORT_TRANSPORTS_SUMMARY(transportSummary.transports, transportSummary.released, transportSummary.rolledBack, transportSummary.rejected, transportSummary.waitingAtEnd, transportSummary.unapprovedReleases)
					: null,
				table: {
					headers: m.EVIDENCE_REPORT_TRANSPORTS_HEADERS,
					widths: [1, 2.2, 1.3, 2.2, 1.2, 1.1, 1.1, 1.1],
					rows: transports.rows.map((t) => [
						t.reference,
						t.route,
						{ text: m.TRANSPORT_STATUS_LABELS[t.status] ?? t.status, tone: t.status === "released" ? "good" : t.status === "rolled_back" || t.status === "rejected" ? "warn" : "neutral" },
						t.items,
						{ text: t.independent ? m.EVIDENCE_REPORT_YES : m.EVIDENCE_REPORT_NO, tone: t.independent ? "good" : t.released ? "bad" : "neutral" },
						reportDay(t.submitted),
						reportDay(t.released),
						reportDay(t.rolledBack),
					]),
					truncated: transports.truncated,
				},
			}),
			section({
				id: "inventory",
				title: m.EVIDENCE_REPORT_INVENTORY,
				summary: m.EVIDENCE_REPORT_INVENTORY_SUMMARY(input.inventory.total, input.inventory.active, input.inventory.notApproved, input.inventory.unowned, input.inventory.highRisk),
			}),
			section({
				id: "audit-log",
				title: m.EVIDENCE_REPORT_AUDIT,
				summary:
					input.audit.organisationEvents === null
						? m.EVIDENCE_REPORT_AUDIT_SUMMARY_ENVIRONMENT(input.audit.environmentEvents)
						: m.EVIDENCE_REPORT_AUDIT_SUMMARY(input.audit.organisationEvents, input.audit.environmentEvents),
				table: { headers: m.EVIDENCE_REPORT_AUDIT_HEADERS, widths: [4, 1], rows: actions.rows.map((a) => [a.label, a.count]), truncated: actions.truncated },
			}),
			section({ id: "files", title: m.EVIDENCE_REPORT_FILES, list: input.files, footnote: m.EVIDENCE_REPORT_VERIFY }),
		],
	};
}
