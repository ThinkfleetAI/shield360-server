import getMessage from "@/constants/messages";
import type { ReportCell, ReportModel, ReportSection } from "@/lib/platform/governance/evidence-package/report-model";
import type { FinanceLedger } from "@/lib/platform/finance/ledger";

// SHIELD: the CFO pack — the ledger for a period as a document to file, with
// the same working the Finance page shows, so an auditor can rebuild every
// figure from the pack alone. Drawn by the evidence package's renderers (PDF
// and HTML); the CSV carries every line item.

const money = (v: number, currency = "USD") =>
	`${currency === "USD" ? "$" : ""}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${currency === "USD" ? "" : ` ${currency}`}`;
const day = (iso: string) => iso.slice(0, 10);
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`;

export function financePackModel(ledger: FinanceLedger, environment: string, generatedAt: Date): ReportModel {
	const m = getMessage();
	const c = ledger.currency;
	const section = (s: Partial<ReportSection> & Pick<ReportSection, "id" | "title">): ReportSection => ({ summary: null, table: null, list: null, footnote: null, ...s });
	const failed = Object.entries(ledger.checks).filter(([, ok]) => !ok).map(([key]) => m.FINANCE_CHECK_LABELS[key] ?? key);
	const equation = m.FINANCE_EQUATION(ledger.parts.map((p) => `${m.FINANCE_PART_LABELS[p.key]} ${money(p.amount, c)}`).join(" + "), money(ledger.total, c));

	const lineSections = ledger.parts
		.filter((p) => p.lines.length)
		.map((p) =>
			section({
				id: `lines-${p.key}`,
				title: m.FINANCE_PACK_LINES_SECTION(m.FINANCE_PART_LABELS[p.key]),
				table: {
					headers: [m.FINANCE_COL_ITEM, m.FINANCE_COL_DETAIL, m.FINANCE_COL_SOURCE, m.FINANCE_COL_AMOUNT],
					widths: [2.4, 3.2, 2.2, 1.2],
					rows: p.lines.map((l): ReportCell[] => [l.label, l.detail, l.source, money(l.amount, c)]),
					truncated: null,
				},
			})
		);

	return {
		title: m.FINANCE_PACK_TITLE,
		subtitle: m.FINANCE_PACK_SUBTITLE(day(ledger.window.start), day(ledger.window.end)),
		notice: { title: m.FINANCE_PACK_NOTICE_TITLE, text: m.FINANCE_PACK_NOTICE },
		details: [
			{ label: m.FINANCE_PACK_ENVIRONMENT, value: environment },
			{ label: m.FINANCE_PACK_PERIOD, value: m.FINANCE_WINDOW(ledger.window.start, ledger.window.end, ledger.window.zone) },
			{ label: m.FINANCE_PACK_TOTAL, value: money(ledger.total, c) },
			{ label: m.FINANCE_PACK_ESTIMATED, value: money(ledger.estimated, c), tone: ledger.estimated > 0 ? "warn" : undefined },
			...(ledger.previousTotal === null ? [] : [{ label: m.FINANCE_PACK_PREVIOUS, value: money(ledger.previousTotal, c) }]),
			{ label: m.FINANCE_PACK_GENERATED, value: generatedAt.toISOString() },
		],
		packageId: `finance-${day(ledger.window.start)}-${day(ledger.window.end)}`,
		signature: { signed: false, keyId: null, text: "" },
		footer: m.FINANCE_PACK_FOOTER(day(ledger.window.start), day(ledger.window.end)),
		sections: [
			section({
				id: "composition",
				title: m.FINANCE_SECTION_COMPOSITION,
				summary: equation,
				table: {
					headers: [m.FINANCE_COL_PART, m.FINANCE_COL_BASIS, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_SHARE],
					widths: [3, 2, 1.5, 1],
					rows: ledger.parts.map((p): ReportCell[] => [
						m.FINANCE_PART_LABELS[p.key],
						{ text: m.FINANCE_BASIS_LABELS[p.basis], tone: p.basis === "estimate" ? "warn" : "neutral" },
						money(p.amount, c),
						ledger.total ? pct(p.amount / ledger.total) : "",
					]),
					truncated: null,
				},
				footnote: failed.length ? m.FINANCE_CHECKS_FAILED(failed.join(", ")) : m.FINANCE_CHECKS_OK,
			}),
			...lineSections,
			section({
				id: "vendors",
				title: m.FINANCE_SECTION_VENDORS,
				table: {
					headers: [m.FINANCE_COL_VENDOR, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_ESTIMATED],
					widths: [3, 1.5, 1.5],
					rows: ledger.byVendor.map((v): ReportCell[] => [v.label, money(v.amount, c), v.estimated ? money(v.estimated, c) : ""]),
					truncated: null,
				},
			}),
			section({
				id: "departments",
				title: m.FINANCE_SECTION_DEPARTMENTS,
				summary: ledger.byDepartment.length ? null : m.FINANCE_NO_DEPARTMENTS,
				table: {
					headers: [m.FINANCE_COL_DEPARTMENT, m.FINANCE_COL_AMOUNT],
					widths: [3, 1.5],
					rows: [...ledger.byDepartment.map((d): ReportCell[] => [d.label, money(d.amount, c)]), [m.FINANCE_UNATTRIBUTED, money(ledger.unattributed, c)]],
					truncated: null,
				},
				footnote: m.FINANCE_UNATTRIBUTED_HINT,
			}),
			section({
				id: "excluded",
				title: m.FINANCE_SECTION_EXCLUDED,
				summary: ledger.excluded.length ? null : m.FINANCE_NOTHING_EXCLUDED,
				table: ledger.excluded.length
					? {
							headers: [m.FINANCE_COL_ITEM, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_REASON],
							widths: [2.5, 1.2, 4],
							rows: ledger.excluded.map((e): ReportCell[] => [e.label, money(e.amount, c), e.reason]),
							truncated: null,
						}
					: null,
			}),
			section({
				id: "freshness",
				title: m.FINANCE_SECTION_FRESHNESS,
				list: [
					m.FINANCE_LAST_BILL(ledger.freshness.lastBillDay),
					m.FINANCE_UNPRICED(ledger.freshness.unpricedResponses, ledger.freshness.unpricedModels.join(", ")),
					...(ledger.otherCurrencies.length ? [m.FINANCE_OTHER_CURRENCIES(ledger.otherCurrencies.join(", "))] : []),
				],
			}),
		],
	};
}

const csvCell = (v: string | number) => {
	const text = String(v);
	// Formula characters are quoted with a leading apostrophe so a spreadsheet never runs them.
	const safe = /^[=+\-@\t\r]/.test(text) && typeof v === "string" ? `'${text}` : text;
	return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Every figure and line item, one table after another, for a spreadsheet. */
export function financePackCsv(ledger: FinanceLedger): string {
	const m = getMessage();
	const rows: (string | number)[][] = [
		[m.FINANCE_PACK_TITLE],
		[m.FINANCE_PACK_PERIOD, ledger.window.start, ledger.window.end, ledger.window.zone],
		[m.FINANCE_PACK_TOTAL, ledger.total, ledger.currency],
		[m.FINANCE_PACK_ESTIMATED, ledger.estimated],
		...(ledger.previousTotal === null ? [] : [[m.FINANCE_PACK_PREVIOUS, ledger.previousTotal]]),
		[],
		[m.FINANCE_COL_PART, m.FINANCE_COL_BASIS, m.FINANCE_COL_ITEM, m.FINANCE_COL_DETAIL, m.FINANCE_COL_SOURCE, m.FINANCE_COL_AMOUNT],
	];
	for (const p of ledger.parts) {
		rows.push([m.FINANCE_PART_LABELS[p.key], m.FINANCE_BASIS_LABELS[p.basis], "", "", "", p.amount]);
		for (const l of p.lines) rows.push(["", "", l.label, l.detail, l.source, l.amount]);
	}
	rows.push([], [m.FINANCE_SECTION_EXCLUDED], [m.FINANCE_COL_ITEM, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_REASON]);
	for (const e of ledger.excluded) rows.push([e.label, e.amount, e.reason]);
	rows.push([], [m.FINANCE_SECTION_VENDORS], [m.FINANCE_COL_VENDOR, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_ESTIMATED]);
	for (const v of ledger.byVendor) rows.push([v.label, v.amount, v.estimated]);
	rows.push([], [m.FINANCE_SECTION_DEPARTMENTS], [m.FINANCE_COL_DEPARTMENT, m.FINANCE_COL_AMOUNT]);
	for (const d of ledger.byDepartment) rows.push([d.label, d.amount]);
	rows.push([m.FINANCE_UNATTRIBUTED, ledger.unattributed]);
	// SHIELD: cost per app and per end customer — estimates, not splits of the total.
	rows.push([], [m.FINANCE_SECTION_APPS], [m.FINANCE_COL_NAME, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_COUNTED]);
	for (const a of ledger.byApplication ?? []) rows.push([a.label, a.amount, a.estimated]);
	rows.push([], [m.FINANCE_SECTION_CUSTOMERS], [m.FINANCE_COL_NAME, m.FINANCE_COL_AMOUNT, m.FINANCE_COL_COUNTED]);
	for (const c of ledger.byCustomer ?? []) rows.push([c.label, c.amount, c.estimated]);
	return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
