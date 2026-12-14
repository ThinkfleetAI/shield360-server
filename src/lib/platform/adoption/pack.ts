import getMessage from "@/constants/messages";
import type { ReportCell, ReportModel, ReportSection } from "@/lib/platform/governance/evidence-package/report-model";
import type { AdoptionReport } from "@/lib/platform/adoption/compose";

// SHIELD: adoption & ROI — the report as a document (PDF, drawn by the
// evidence package's renderer) and as a spreadsheet (CSV). Both carry the
// calculation trail and the assumptions, and both keep estimates apart from
// spend. No person is named in either: the report holds counts only.

const day = (iso: string) => iso.slice(0, 10);

export function adoptionPackModel(report: AdoptionReport, environment: string, generatedAt: Date): ReportModel {
	const m = getMessage();
	const c = report.currency;
	const money = (v: number | null) => (v === null ? "—" : m.ADOPTION_MONEY(v, c));
	const pct = (v: number | null) => m.ADOPTION_PCT(v);
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const t = report.totals;
	const estimateTone = { tone: "warn" as const };

	return {
		title: m.ADOPTION_PACK_TITLE,
		subtitle: m.ADOPTION_PACK_SUBTITLE(day(report.window.start), day(report.window.end)),
		notice: { title: m.ADOPTION_PACK_NOTICE_TITLE, text: m.ADOPTION_PACK_NOTICE },
		details: [
			{ label: m.ADOPTION_PACK_ENVIRONMENT, value: environment },
			{ label: m.ADOPTION_PACK_PERIOD, value: m.ADOPTION_PACK_SUBTITLE(day(report.window.start), day(report.window.end)) },
			{ label: m.ADOPTION_TILE_ACTIVE, value: String(t.activeUsers) },
			{ label: m.ADOPTION_TILE_SPEND, value: money(t.spend), ...(t.spendEstimated > 0 ? estimateTone : {}) },
			{ label: m.ADOPTION_TILE_HOURS, value: m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_HOURS(report.roi.hoursSaved)), ...estimateTone },
			{ label: m.ADOPTION_PACK_GENERATED, value: generatedAt.toISOString() },
		],
		packageId: `adoption-${day(report.window.start)}-${day(report.window.end)}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.ADOPTION_PACK_FOOTER(day(report.window.start), day(report.window.end)),
		sections: [
			section({
				id: "headline",
				title: m.ADOPTION_SECTION_HEADLINE,
				table: {
					headers: [m.ADOPTION_COL_FIGURE, m.ADOPTION_COL_VALUE],
					widths: [3, 2],
					rows: [
						[m.ADOPTION_TILE_ACTIVE, String(t.activeUsers)],
						[m.ADOPTION_COL_DAU, String(t.dau)],
						[m.ADOPTION_COL_WAU, String(t.wau)],
						[m.ADOPTION_COL_MAU, String(t.mau)],
						[m.ADOPTION_TILE_ADOPTION, pct(t.adoptionRate)],
						[m.ADOPTION_TILE_UNUSED, m.ADOPTION_UNUSED_VALUE(t.unusedSeats, money(t.unusedSeatCost))],
						[m.ADOPTION_TILE_SPEND, money(t.spend)],
						[m.ADOPTION_TILE_COST_PER_USER, money(t.costPerActiveUser)],
						[m.ADOPTION_TILE_HOURS, { text: m.ADOPTION_ESTIMATE_LABEL(m.ADOPTION_HOURS(report.roi.hoursSaved)), tone: "warn" }],
						[m.ADOPTION_TILE_VALUE, { text: report.roi.valueEstimate === null ? "—" : m.ADOPTION_ESTIMATE_LABEL(money(report.roi.valueEstimate)), tone: "warn" }],
					],
					truncated: null,
				},
				footnote: m.ADOPTION_NOT_SPEND,
			}),
			section({
				id: "apps",
				title: m.ADOPTION_SECTION_APPS,
				summary: report.apps.length ? null : m.ADOPTION_NO_ACTIVITY,
				table: report.apps.length
					? {
							headers: [m.ADOPTION_COL_APP, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_DAU, m.ADOPTION_COL_WAU, m.ADOPTION_COL_MAU, m.ADOPTION_COL_DAYS_PER_USER, m.ADOPTION_COL_DEPTH],
							widths: [2.4, 1, 1, 1, 1, 1.2, 1.4],
							rows: report.apps.map((a): ReportCell[] => [
								m.ADOPTION_APP_LABEL(a.label, a.source),
								a.activeUsers,
								a.dau,
								a.wau,
								a.mau,
								a.activeDaysPerUser ?? "—",
								a.activityPerUser === null ? "—" : m.ADOPTION_DEPTH(a.activityPerUser, a.source),
							]),
							truncated: null,
						}
					: null,
			}),
			section({
				id: "seats",
				title: m.ADOPTION_SECTION_SEATS,
				summary: report.seats.length ? null : m.ADOPTION_NO_SEATS,
				table: report.seats.length
					? {
							headers: [m.ADOPTION_COL_SUBSCRIPTION, m.ADOPTION_COL_SEATS, m.ADOPTION_COL_ACTIVE_HOLDERS, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_SEAT_COST, m.ADOPTION_COL_UNUSED_COST, m.ADOPTION_COL_COST_PER_USER],
							widths: [2.4, 1, 1, 1, 1.2, 1.2, 1.2],
							rows: report.seats.map((s): ReportCell[] => [
								s.name,
								Math.max(s.seatsPurchased, s.seatsHeld),
								s.activeHolders,
								pct(s.adoptionRate),
								money(s.seatCost),
								money(s.unusedSeatCost),
								money(s.costPerActiveUser),
							]),
							truncated: null,
						}
					: null,
				footnote: m.ADOPTION_SEATS_FOOTNOTE,
			}),
			section({
				id: "departments",
				title: m.ADOPTION_SECTION_DEPARTMENTS,
				summary: report.directoryConnected ? null : m.ADOPTION_NO_DIRECTORY,
				table: report.departments.length
					? {
							headers: [m.ADOPTION_COL_DEPARTMENT, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_PEOPLE, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_COST, m.ADOPTION_COL_COST_PER_USER, m.ADOPTION_COL_HOURS],
							widths: [2.4, 1, 1, 1, 1.2, 1.2, 1.2],
							rows: report.departments.map((d): ReportCell[] => [
								d.department,
								d.activeUsers,
								d.people ?? "—",
								pct(d.adoptionRate),
								money(d.cost),
								money(d.costPerActiveUser),
								{ text: m.ADOPTION_HOURS(d.hoursSaved), tone: "warn" },
							]),
							truncated: null,
						}
					: null,
			}),
			section({
				id: "use-cases",
				title: m.ADOPTION_SECTION_USE_CASES,
				summary: report.provenance.recording ? null : m.ADOPTION_USE_CASES_NEED_PROVENANCE,
				table: report.useCases.length
					? {
							headers: [m.ADOPTION_COL_USE_CASE, m.ADOPTION_COL_ACTIONS, m.ADOPTION_COL_PEOPLE_ACTIVE, m.ADOPTION_COL_MINUTES, m.ADOPTION_COL_HOURS],
							widths: [2.4, 1.2, 1, 1.2, 1.2],
							rows: report.useCases.map((u): ReportCell[] => [
								m.ADOPTION_USE_CASE_LABEL(u.actionType),
								u.actions,
								u.people,
								u.minutes === null ? m.ADOPTION_NO_ASSUMPTION : m.ADOPTION_MINUTES(u.minutes),
								{ text: m.ADOPTION_HOURS(u.hoursSaved), tone: "warn" },
							]),
							truncated: null,
						}
					: null,
				footnote: m.ADOPTION_ROI_FOOTNOTE,
			}),
			section({
				id: "trail",
				title: m.ADOPTION_SECTION_TRAIL,
				table: {
					headers: [m.ADOPTION_COL_FIGURE, m.ADOPTION_COL_VALUE, m.ADOPTION_COL_FORMULA, m.ADOPTION_COL_INPUTS, m.ADOPTION_COL_SOURCE, m.ADOPTION_COL_BASIS],
					widths: [1.6, 1, 2.4, 2.4, 1.6, 0.9],
					rows: report.trail.map((e): ReportCell[] => [e.figure, e.value, e.formula, e.inputs, e.source, { text: m.ADOPTION_BASIS_LABELS[e.basis], tone: e.basis === "estimate" || e.basis === "assumption" ? "warn" : "neutral" }]),
					truncated: null,
				},
				footnote: report.checks.seatsMatchLedger ? m.ADOPTION_CHECK_OK : m.ADOPTION_CHECK_FAILED,
			}),
		],
	};
}

const csvCell = (v: string | number | null) => {
	const text = v === null ? "" : String(v);
	// Formula characters are quoted with a leading apostrophe so a spreadsheet never runs them.
	const safe = /^[=+\-@\t\r]/.test(text) && typeof v === "string" ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Every table and the calculation trail, one after another, for a spreadsheet. Amounts are plain numbers. */
export function adoptionCsv(report: AdoptionReport): string {
	const m = getMessage();
	const t = report.totals;
	const rows: (string | number | null)[][] = [
		[m.ADOPTION_PACK_TITLE],
		[m.ADOPTION_PACK_PERIOD, report.window.start, report.window.end],
		[m.ADOPTION_COL_CURRENCY, report.currency],
		[m.ADOPTION_NOT_SPEND],
		[],
		[m.ADOPTION_COL_FIGURE, m.ADOPTION_COL_VALUE, m.ADOPTION_COL_BASIS],
		[m.ADOPTION_TILE_ACTIVE, t.activeUsers, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_COL_DAU, t.dau, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_COL_WAU, t.wau, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_COL_MAU, t.mau, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_TILE_ADOPTION, t.adoptionRate, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_COL_UNUSED_SEATS, t.unusedSeats, m.ADOPTION_BASIS_LABELS.count],
		[m.ADOPTION_COL_UNUSED_COST, t.unusedSeatCost, m.ADOPTION_BASIS_LABELS.billed],
		[m.ADOPTION_TILE_SPEND, t.spend, t.spendEstimated > 0 ? m.ADOPTION_BASIS_LABELS.estimate : m.ADOPTION_BASIS_LABELS.billed],
		[m.ADOPTION_COL_SPEND_ESTIMATED, t.spendEstimated, m.ADOPTION_BASIS_LABELS.estimate],
		[m.ADOPTION_TILE_COST_PER_USER, t.costPerActiveUser, t.spendEstimated > 0 ? m.ADOPTION_BASIS_LABELS.estimate : m.ADOPTION_BASIS_LABELS.billed],
		[m.ADOPTION_TILE_HOURS, report.roi.hoursSaved, m.ADOPTION_BASIS_LABELS.estimate],
		[m.ADOPTION_TILE_VALUE, report.roi.valueEstimate, m.ADOPTION_BASIS_LABELS.estimate],
		[],
		[m.ADOPTION_SECTION_APPS],
		[m.ADOPTION_COL_APP, m.ADOPTION_COL_SOURCE_KIND, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_PREVIOUS, m.ADOPTION_COL_DAU, m.ADOPTION_COL_WAU, m.ADOPTION_COL_MAU, m.ADOPTION_COL_DAYS_PER_USER, m.ADOPTION_COL_ACTIVITY, m.ADOPTION_COL_HOURS],
		...report.apps.map((a) => [a.label, a.source, a.activeUsers, a.previousActiveUsers, a.dau, a.wau, a.mau, a.activeDaysPerUser, a.activity, a.hoursSaved]),
		[],
		[m.ADOPTION_SECTION_SEATS],
		[m.ADOPTION_COL_SUBSCRIPTION, m.ADOPTION_COL_SEATS, m.ADOPTION_COL_ACTIVE_HOLDERS, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_SEAT_COST, m.ADOPTION_COL_UNUSED_COST, m.ADOPTION_COL_COST_PER_USER, m.ADOPTION_COL_INPUTS],
		...report.seats.map((s) => [s.name, Math.max(s.seatsPurchased, s.seatsHeld), s.activeHolders, s.adoptionRate, s.seatCost, s.unusedSeatCost, s.costPerActiveUser, s.detail]),
		[],
		[m.ADOPTION_SECTION_DEPARTMENTS],
		[m.ADOPTION_COL_DEPARTMENT, m.ADOPTION_COL_ACTIVE, m.ADOPTION_COL_PEOPLE, m.ADOPTION_COL_ADOPTION, m.ADOPTION_COL_DAYS_PER_USER, m.ADOPTION_COL_COST, m.ADOPTION_COL_SPEND_ESTIMATED, m.ADOPTION_COL_COST_PER_USER, m.ADOPTION_COL_HOURS],
		...report.departments.map((d) => [d.department, d.activeUsers, d.people, d.adoptionRate, d.activeDaysPerUser, d.cost, d.costEstimated, d.costPerActiveUser, d.hoursSaved]),
		[],
		[m.ADOPTION_SECTION_USE_CASES],
		[m.ADOPTION_COL_USE_CASE, m.ADOPTION_COL_ACTIONS, m.ADOPTION_COL_PEOPLE_ACTIVE, m.ADOPTION_COL_MINUTES, m.ADOPTION_COL_HOURS],
		...report.useCases.map((u) => [m.ADOPTION_USE_CASE_LABEL(u.actionType), u.actions, u.people, u.minutes, u.hoursSaved]),
		[],
		[m.ADOPTION_SECTION_TRAIL],
		[m.ADOPTION_COL_FIGURE, m.ADOPTION_COL_VALUE, m.ADOPTION_COL_FORMULA, m.ADOPTION_COL_INPUTS, m.ADOPTION_COL_SOURCE, m.ADOPTION_COL_BASIS],
		...report.trail.map((e) => [e.figure, e.value, e.formula, e.inputs, e.source, m.ADOPTION_BASIS_LABELS[e.basis]]),
		[report.checks.seatsMatchLedger ? m.ADOPTION_CHECK_OK : m.ADOPTION_CHECK_FAILED],
	];
	return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
