import getMessage from "@/constants/messages";
import type { ControlHistoryReport } from "@/lib/platform/governance/controls/history-model";
import type { FrameworkControls, SoaEntry } from "@/lib/platform/governance/controls/types";
import { cellText, type ReportModel, type ReportSection, type ReportTable } from "./report-model";

// SHIELD: evidence packages — the human-readable parts: README.txt,
// report.html and report.pdf. All are built from the same data as the JSON
// files beside them and add nothing those do not carry. The report's content
// is laid out once in report-model.ts; report.html (here) and report.pdf
// (report-pdf.ts) draw that model. report.html is one self-contained file (no
// scripts, no network), so it opens anywhere, offline.

export type ReportInput = {
	packageId: string;
	generatedAt: string;
	generatedByUserId: string | null;
	/** SHIELD: the generator's display name, for the report's prose; the id stays in the manifest. */
	generatedByName?: string | null;
	environment: { databaseConfigId: string; name: string | null; projectName: string | null; organisationName?: string | null };
	framework: { id: string; name: string; version: string };
	period: { from: string; to: string };
	signed: boolean;
	keyId: string | null;
	disclaimer: string;
	controls: FrameworkControls | null;
	soa: SoaEntry[];
	history: ControlHistoryReport | null;
	risks: { total: number; open: number; highOrCritical: number; unowned: number; rows: { title: string; level: string; status: string; owner: string; score: number }[] };
	/** SHIELD: findings and corrective actions over the period (findings/period.ts). */
	findings: {
		summary: { opened: number; closed: number; openAtEnd: number; acceptedAtEnd: number; overdueAtEnd: number };
		rows: { id: string; title: string; severity: string; status: string; owner: string; dueDate: string; controls: string; opened: string; closed: string; overdue: boolean }[];
	};
	/** SHIELD: internal audits planned or reported in the period (management-system/evidence.ts). */
	internalAudits: { id: string; title: string; framework: string; plannedDate: string; status: string; reportedAt: string; controls: number; conclusions: Record<string, number> }[];
	/** SHIELD: management reviews that met in the period. */
	managementReviews: {
		id: string;
		title: string;
		meetingDate: string;
		period: string;
		status: string;
		attendees: number;
		actions: { total: number; open: number; done: number; cancelled: number; overdue: number };
		signedOffAt: string;
	}[];
	/** SHIELD: AI requests and their decisions over the period (intake/period.ts). */
	intake: {
		summary: { submitted: number; approved: number; rejected: number; withdrawn: number; openAtEnd: number; overdueAtEnd: number };
		rows: { id: string; name: string; type: string; status: string; riskRating: string; submitted: string; decided: string; expires: string; effects: string; overdue: boolean }[];
	};
	/** SHIELD: AI system impact assessments live during the period, and today's coverage of the in-scope assets. */
	impactAssessments?: {
		summary: { inScope: number; assessed: number; overdue: number; missing: number; inReview: number } | null;
		rows: { asset: string; version: number; status: string; overdue: boolean; residualRisk: string; decision: string; approved: string; nextReview: string }[];
	};
	/** SHIELD: transports into or out of the environment over the period (transports/evidence.ts). */
	transports?: {
		summary: { transports: number; released: number; rolledBack: number; rejected: number; waitingAtEnd: number; unapprovedReleases: number };
		rows: { reference: string; route: string; status: string; items: string; independent: boolean; submitted: string; released: string; rolledBack: string }[];
	};
	inventory: { total: number; active: number; notApproved: number; unowned: number; highRisk: number };
	/** organisationEvents is null in an Auditor's package: their environment's counts only. */
	audit: { organisationEvents: number | null; environmentEvents: number; actions: { action: string; count: number }[] };
	files: string[];
};

const esc = (value: unknown) =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

function table(t: ReportTable): string {
	if (!t.rows.length) return `<p class="muted">${esc(getMessage().EVIDENCE_REPORT_NONE)}</p>`;
	return `<div class="wrap"><table><thead><tr>${t.headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${t.rows
		.map((r) => `<tr>${r.map((c) => `<td>${esc(cellText(c))}</td>`).join("")}</tr>`)
		.join("")}</tbody></table></div>${t.truncated ? `\n<p class="muted">${esc(t.truncated)}</p>` : ""}`;
}

function section(s: ReportSection): string {
	return [
		`<h2 id="${esc(s.id)}">${esc(s.title)}</h2>`,
		s.summary !== null ? `<p class="muted">${esc(s.summary)}</p>` : "",
		s.table ? table(s.table) : "",
		s.list ? `<ul>${s.list.map((f) => `<li><code>${esc(f)}</code></li>`).join("")}</ul>` : "",
		s.footnote !== null ? `<p class="muted">${esc(s.footnote)}</p>` : "",
	]
		.filter(Boolean)
		.join("\n");
}

/** report.html: one self-contained page from the report model. */
export function renderReportHtml(model: ReportModel): string {
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(model.title)}</title>
<style>
:root{--bg:#fff;--fg:#1c1917;--muted:#57534e;--line:#e7e5e4;--head:#f5f5f4}
@media (prefers-color-scheme:dark){:root{--bg:#0c0a09;--fg:#f5f5f4;--muted:#a8a29e;--line:#292524;--head:#1c1917}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;padding:24px 16px}
main{max-width:1100px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}
.muted{color:var(--muted)}.note{border:1px solid var(--line);border-radius:8px;padding:12px;margin:12px 0}
dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:12px 0}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%;margin:8px 0;font-size:13px}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{background:var(--head);font-weight:600}.wrap{overflow-x:auto}
</style>
</head>
<body><main>
${model.kicker ? `<p class="muted">${esc(model.kicker)}</p>\n` : ""}<h1>${esc(model.title)}</h1>
<p class="muted">${esc(model.subtitle)}</p>
<div class="note"><strong>${esc(model.notice.title)}</strong> ${esc(model.notice.text)}</div>
<dl>
${model.details.map((d) => `<dt>${esc(d.label)}</dt><dd>${esc(d.value)}</dd>`).join("\n")}
</dl>
${model.sections.map(section).join("\n")}
</main></body>
</html>
`;
}

export function renderReadme(input: Pick<ReportInput, "packageId" | "generatedAt" | "environment" | "framework" | "period" | "signed" | "keyId" | "files">): string {
	const m = getMessage();
	return [
		m.EVIDENCE_README_TITLE,
		"",
		m.EVIDENCE_README_WHAT(input.framework.name, input.period.from, input.period.to),
		"",
		`${m.EVIDENCE_NOT_CERTIFICATION_TITLE} ${m.EVIDENCE_NOT_CERTIFICATION}`,
		"",
		`${m.EVIDENCE_REPORT_PACKAGE}: ${input.packageId}`,
		`${m.EVIDENCE_REPORT_ENVIRONMENT}: ${[input.environment.projectName, input.environment.name].filter(Boolean).join(" / ")} (${input.environment.databaseConfigId})`,
		`${m.EVIDENCE_REPORT_FRAMEWORK}: ${input.framework.name} ${input.framework.version} (${input.framework.id})`,
		`${m.EVIDENCE_REPORT_GENERATED}: ${input.generatedAt}`,
		`${m.EVIDENCE_REPORT_SIGNATURE}: ${input.signed ? m.EVIDENCE_REPORT_SIGNED(input.keyId ?? "") : m.EVIDENCE_REPORT_UNSIGNED}`,
		"",
		m.EVIDENCE_README_FILES_TITLE,
		...input.files.map((f) => `  ${f}${m.EVIDENCE_README_FILE_NOTES[f] ? `  ${m.EVIDENCE_README_FILE_NOTES[f]}` : ""}`),
		"",
		m.EVIDENCE_README_VERIFY_TITLE,
		...(input.signed ? m.EVIDENCE_README_VERIFY_SIGNED : m.EVIDENCE_README_VERIFY_UNSIGNED),
		"",
	].join("\n");
}
