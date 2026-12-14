import getMessage from "@/constants/messages";
import type { ReportCell, ReportModel, ReportSection } from "@/lib/platform/governance/evidence-package/report-model";
import { chargeOf } from "@/lib/platform/finance/chargeback/allocate";
import { csvOf } from "@/lib/platform/finance/chargeback/csv";
import type { ChargebackStatement, StatementLine } from "@/lib/platform/finance/chargeback/shared";

// SHIELD: chargeback — the month's statement as a file: a PDF (drawn by the
// evidence package's renderer, like the CFO pack) and a CSV with every line.
// Both carry the working: each line's ledger row, mapping or rule and split,
// the estimated part, the unallocated remainder, each environment's ledger
// with its freshness, and the reconciliation to the ledgers' total.

const money = (v: number, currency = "USD") =>
	`${currency === "USD" ? "$" : ""}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency === "USD" ? "" : ` ${currency}`}`;

function sourceLabel(source: StatementLine["source"]): string {
	const m = getMessage();
	return m.CHARGEBACK_SOURCE_LABELS[source] ?? source;
}

export function statementReportModel(s: ChargebackStatement, organisation: string): ReportModel {
	const m = getMessage();
	const c = s.currency;
	const section = (x: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...x });
	const modeLabel = s.mode === "chargeback" ? m.CHARGEBACK_MODE_CHARGEBACK : m.CHARGEBACK_MODE_SHOWBACK;
	const lineRows = (lines: StatementLine[]): ReportCell[][] =>
		lines.map((l): ReportCell[] => [`${l.projectName} / ${l.environment}`, sourceLabel(l.source), l.label, l.how, money(l.amount, c), l.estimated ? { text: money(l.estimated, c), tone: "warn" } : ""]);
	const lineHeaders = [m.CHARGEBACK_COL_ENVIRONMENT, m.CHARGEBACK_COL_SOURCE, m.CHARGEBACK_COL_ITEM, m.CHARGEBACK_COL_HOW, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED];
	const lineWidths = [1.8, 1.1, 1.6, 4, 1.1, 1.1];

	return {
		title: m.CHARGEBACK_STATEMENT_TITLE(modeLabel),
		subtitle: m.CHARGEBACK_STATEMENT_SUBTITLE(s.month, organisation),
		notice: { title: modeLabel, text: s.mode === "chargeback" ? m.CHARGEBACK_MODE_CHARGEBACK_HINT : m.CHARGEBACK_MODE_SHOWBACK_HINT },
		details: [
			{ label: m.CHARGEBACK_PERIOD, value: m.FINANCE_WINDOW(s.window.start, s.window.end, s.window.zone) },
			{ label: m.CHARGEBACK_TOTAL, value: money(s.total, c) },
			{ label: m.CHARGEBACK_ALLOCATED, value: money(s.allocated, c) },
			{ label: m.CHARGEBACK_UNALLOCATED, value: money(s.unallocated, c), tone: s.unallocated !== 0 ? "warn" : undefined },
			{ label: m.CHARGEBACK_ESTIMATED, value: money(s.estimated, c), tone: s.estimated > 0 ? "warn" : undefined },
			{ label: m.CHARGEBACK_GENERATED, value: s.generatedAt },
		],
		packageId: `chargeback-${s.month}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.CHARGEBACK_STATEMENT_FOOTER(s.month),
		sections: [
			section({
				id: "summary",
				title: m.CHARGEBACK_SECTION_SUMMARY,
				summary: m.CHARGEBACK_RECONCILE(money(s.allocated, c), money(s.unallocated, c), money(s.total, c)),
				table: {
					headers: [m.CHARGEBACK_COL_COST_CENTRE, m.CHARGEBACK_COL_CODE, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED, s.mode === "chargeback" ? m.CHARGEBACK_COL_CHARGED : m.CHARGEBACK_COL_SHOWN],
					widths: [3, 1.4, 1.4, 1.4, 1.4],
					rows: [
						...s.costCentres.map((cc): ReportCell[] => [cc.name, cc.code, money(cc.amount, c), cc.estimated ? { text: money(cc.estimated, c), tone: "warn" } : "", money(chargeOf(cc, s.mode), c)]),
						[{ text: m.CHARGEBACK_UNALLOCATED, tone: "warn" }, "", money(s.unallocated, c), "", ""],
					],
					truncated: null,
				},
				footnote: s.checks.reconciles ? m.CHARGEBACK_CHECK_OK : m.CHARGEBACK_CHECK_FAILED,
			}),
			...s.costCentres
				.filter((cc) => cc.lines.length)
				.map((cc) =>
					section({
						id: `cc-${cc.id}`,
						title: m.CHARGEBACK_SECTION_CENTRE(cc.name, cc.code),
						table: { headers: lineHeaders, widths: lineWidths, rows: lineRows(cc.lines), truncated: null },
					})
				),
			section({
				id: "unallocated",
				title: m.CHARGEBACK_UNALLOCATED,
				summary: s.unallocatedLines.length ? null : m.CHARGEBACK_NOTHING_UNALLOCATED,
				table: s.unallocatedLines.length ? { headers: lineHeaders, widths: lineWidths, rows: lineRows(s.unallocatedLines), truncated: null } : null,
			}),
			section({
				id: "ledgers",
				title: m.CHARGEBACK_SECTION_LEDGERS,
				table: {
					headers: [m.CHARGEBACK_COL_ENVIRONMENT, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED, m.CHARGEBACK_COL_LAST_BILL, m.CHARGEBACK_COL_CHECKS],
					widths: [3, 1.4, 1.4, 1.4, 1.2],
					rows: s.ledgers.map((l): ReportCell[] => [`${l.projectName} / ${l.environment}`, money(l.total, c), money(l.estimated, c), l.lastBillDay ?? "—", l.checksOk ? m.CHARGEBACK_CHECKS_PASS : { text: m.CHARGEBACK_CHECKS_FAIL, tone: "warn" }]),
					truncated: null,
				},
				footnote: m.CHARGEBACK_LEDGER_SOURCE,
			}),
			section({
				id: "notes",
				title: m.CHARGEBACK_SECTION_NOTES,
				list: [
					...s.notes,
					...s.skipped.map((x) => m.CHARGEBACK_SKIPPED_LINE(`${x.projectName} / ${x.environment}`, x.reason)),
					...(s.otherCurrencies.length ? [m.FINANCE_OTHER_CURRENCIES(s.otherCurrencies.join(", "))] : []),
					m.CHARGEBACK_METHOD_NOTE,
				],
			}),
		],
	};
}

/** Every figure and line, for a spreadsheet. */
export function statementCsv(s: ChargebackStatement): string {
	const m = getMessage();
	const rows: (string | number)[][] = [
		[m.CHARGEBACK_STATEMENT_TITLE(s.mode === "chargeback" ? m.CHARGEBACK_MODE_CHARGEBACK : m.CHARGEBACK_MODE_SHOWBACK)],
		[m.CHARGEBACK_PERIOD, s.window.start, s.window.end, s.window.zone],
		[m.CHARGEBACK_TOTAL, s.total, s.currency],
		[m.CHARGEBACK_ALLOCATED, s.allocated],
		[m.CHARGEBACK_UNALLOCATED, s.unallocated],
		[m.CHARGEBACK_ESTIMATED, s.estimated],
		[m.CHARGEBACK_GENERATED, s.generatedAt],
		[],
		[m.CHARGEBACK_COL_COST_CENTRE, m.CHARGEBACK_COL_CODE, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED, m.CHARGEBACK_COL_BILLED, s.mode === "chargeback" ? m.CHARGEBACK_COL_CHARGED : m.CHARGEBACK_COL_SHOWN],
		...s.costCentres.map((cc) => [cc.name, cc.code, cc.amount, cc.estimated, cc.billed, chargeOf(cc, s.mode)]),
		[m.CHARGEBACK_UNALLOCATED, "", s.unallocated, "", "", ""],
		[],
		[m.CHARGEBACK_COL_COST_CENTRE, m.CHARGEBACK_COL_CODE, m.CHARGEBACK_COL_ENVIRONMENT, m.CHARGEBACK_COL_SOURCE, m.CHARGEBACK_COL_ITEM, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED, m.CHARGEBACK_COL_HOW],
	];
	const centreOf = new Map(s.costCentres.map((cc) => [cc.id, cc]));
	for (const l of [...s.costCentres.flatMap((cc) => cc.lines), ...s.unallocatedLines]) {
		const cc = l.costCentreId ? centreOf.get(l.costCentreId) : null;
		rows.push([cc?.name ?? m.CHARGEBACK_UNALLOCATED, cc?.code ?? "", `${l.projectName} / ${l.environment}`, sourceLabel(l.source), l.label, l.amount, l.estimated, l.how]);
	}
	rows.push([], [m.CHARGEBACK_SECTION_LEDGERS], [m.CHARGEBACK_COL_ENVIRONMENT, m.CHARGEBACK_COL_AMOUNT, m.CHARGEBACK_COL_ESTIMATED, m.CHARGEBACK_COL_LAST_BILL, m.CHARGEBACK_COL_CHECKS]);
	for (const l of s.ledgers) rows.push([`${l.projectName} / ${l.environment}`, l.total, l.estimated, l.lastBillDay ?? "", l.checksOk ? m.CHARGEBACK_CHECKS_PASS : m.CHARGEBACK_CHECKS_FAIL]);
	rows.push([], [m.CHARGEBACK_SECTION_NOTES]);
	for (const n of s.notes) rows.push([n]);
	for (const x of s.skipped) rows.push([m.CHARGEBACK_SKIPPED_LINE(`${x.projectName} / ${x.environment}`, x.reason)]);
	rows.push([m.CHARGEBACK_METHOD_NOTE], [m.CHARGEBACK_RECONCILE(String(s.allocated), String(s.unallocated), String(s.total)), s.checks.reconciles ? m.CHARGEBACK_CHECKS_PASS : m.CHARGEBACK_CHECKS_FAIL]);
	return csvOf(rows);
}
