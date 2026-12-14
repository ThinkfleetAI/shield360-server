import PDFDocument from "pdfkit";
import getMessage from "@/constants/messages";
import { REPORT_FONT_BOLD_BASE64, REPORT_FONT_RANGES, REPORT_FONT_REGULAR_BASE64 } from "./report-font";
import { cellText, type ReportCell, type ReportModel, type ReportSection, type ReportTable, type ReportTone } from "./report-model";

// SHIELD: evidence packages — report.pdf, drawn from the same report model
// as report.html (report-model.ts), in the same order: a cover with what the
// package covers, whether it is signed and the not-a-certification
// statement; a table of contents; then each section, its tables wrapping
// long text and repeating their headers on every page they run onto. Every
// page has a footer with the package id and its page number.
//
// pdfkit, in-process: no browser, no fonts read from disk (report-font.ts
// embeds a Latin subset of Noto Sans), no network, no scripts, no links out.
// Every customer-entered string is drawn as text through the embedded font
// (pdfkit writes glyph ids, never a content-stream operator taken from the
// text), after pdfText() has replaced what the font cannot show. The model's
// row limits bound the page count; the output is collected in memory, and a
// document past REPORT_PDF_MAX_BYTES is refused rather than finished.

/** Its name in the package. */
export const REPORT_PDF_PATH = "report.pdf";
export const REPORT_PDF_MAX_BYTES = 32 * 1024 * 1024;
/** A cell's text is cut here; the JSON and CSV files carry it whole. */
export const REPORT_PDF_MAX_CELL_CHARS = 2_000;

export class ReportPdfTooLargeError extends Error {}

const PAGE = { size: "A4" as const, width: 595.28, height: 841.89, margin: 48, top: 56, bottom: 64 };
const CONTENT_WIDTH = PAGE.width - 2 * PAGE.margin;
const COLOURS = { text: "#1c1917", muted: "#57534e", line: "#d6d3d1", head: "#f5f5f4", accent: "#c2410c", note: "#fff7ed", noteLine: "#fdba74" };
/** Beside a status label, never instead of it. */
const TONE_COLOURS: Record<ReportTone, string> = { good: "#15803d", warn: "#b45309", bad: "#b91c1c", neutral: "#a8a29e" };
const TABLE = { size: 7.5, pad: 3.5, dot: 5, dotGap: 4 };

const REGULAR = "report-regular";
const BOLD = "report-bold";

let fonts: { regular: Buffer; bold: Buffer } | null = null;
function fontData() {
	fonts ??= { regular: Buffer.from(REPORT_FONT_REGULAR_BASE64, "base64"), bold: Buffer.from(REPORT_FONT_BOLD_BASE64, "base64") };
	return fonts;
}

const covered = (cp: number) => REPORT_FONT_RANGES.some(([from, to]) => cp >= from && cp <= to);

/**
 * Text as the report font can draw it: control characters become spaces
 * (newlines stay), an accented letter the font lacks loses its accent, and
 * anything else it cannot show becomes "?". Cut at `max` characters.
 */
export function pdfText(value: unknown, max: number = REPORT_PDF_MAX_CELL_CHARS): string {
	const raw = String(value ?? "");
	// Bound the work before normalising: a cell never shows more than `max`.
	const text = (raw.length > max * 2 ? raw.slice(0, max * 2) : raw).normalize("NFC");
	let out = "";
	let count = 0;
	for (const ch of text) {
		if (count >= max) {
			out += "…";
			break;
		}
		count++;
		const cp = ch.codePointAt(0) ?? 0;
		if (cp === 0x0a) out += "\n";
		else if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || cp === 0x2028 || cp === 0x2029) out += " ";
		else if (covered(cp)) out += ch;
		else {
			const base = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
			out += base && Array.from(base).every((c) => covered(c.codePointAt(0) ?? 0)) ? base : "?";
		}
	}
	return out;
}

type Doc = InstanceType<typeof PDFDocument>;

class ReportPdf {
	readonly doc: Doc;
	private readonly m = getMessage();
	private readonly sectionPages = new Map<string, number>();

	constructor(
		private readonly model: ReportModel,
		generatedAt: Date
	) {
		const { regular, bold } = fontData();
		this.doc = new PDFDocument({
			size: PAGE.size,
			margins: { top: PAGE.top, bottom: PAGE.bottom, left: PAGE.margin, right: PAGE.margin },
			bufferPages: true,
			autoFirstPage: true,
			// The embedded font from the start, so no standard font is ever loaded.
			font: regular as unknown as string,
			lang: "en",
			displayTitle: true,
			pdfVersion: "1.7",
			info: {
				Title: pdfText(model.title, 300),
				Subject: pdfText(model.subtitle, 300),
				Author: "Shield360",
				Creator: "Shield360",
				Producer: "Shield360",
				CreationDate: generatedAt,
				ModDate: generatedAt,
			},
		});
		this.doc.registerFont(REGULAR, regular);
		this.doc.registerFont(BOLD, bold);
	}

	private get bottom() {
		return PAGE.height - PAGE.bottom;
	}

	private pageNumber() {
		const range = this.doc.bufferedPageRange();
		return range.start + range.count;
	}

	private text(value: string, options: { font?: string; size?: number; colour?: string; x?: number; width?: number; gap?: number } = {}) {
		const { doc } = this;
		doc.font(options.font ?? REGULAR).fontSize(options.size ?? 9.5).fillColor(options.colour ?? COLOURS.text);
		doc.text(value, options.x ?? PAGE.margin, doc.y, { width: options.width ?? CONTENT_WIDTH });
		doc.y += options.gap ?? 0;
	}

	/** Starts a new page unless `height` still fits on this one. */
	private ensure(height: number) {
		if (this.doc.y + height > this.bottom) this.doc.addPage();
	}

	private dot(x: number, y: number, tone: ReportTone) {
		this.doc.save().rect(x, y, TABLE.dot, TABLE.dot).fill(TONE_COLOURS[tone]).restore();
	}

	cover() {
		const { doc, model, m } = this;
		doc.y = PAGE.top + 24;
		// SHIELD: a report that is not an evidence package names itself.
		this.text(pdfText(model.kicker ?? m.EVIDENCE_REPORT_KICKER, 200).toUpperCase(), { font: BOLD, size: 9, colour: COLOURS.accent, gap: 10 });
		this.text(pdfText(model.title, 300), { font: BOLD, size: 24, gap: 4 });
		this.text(pdfText(model.subtitle, 300), { size: 11, colour: COLOURS.muted, gap: 14 });
		doc.save().moveTo(PAGE.margin, doc.y).lineTo(PAGE.margin + CONTENT_WIDTH, doc.y).lineWidth(1.5).strokeColor(COLOURS.accent).stroke().restore();
		doc.y += 18;

		const labelWidth = 120;
		const valueX = PAGE.margin + labelWidth;
		const valueWidth = CONTENT_WIDTH - labelWidth;
		for (const detail of model.details) {
			const value = pdfText(detail.value, 600);
			const tone = detail.tone;
			doc.font(REGULAR).fontSize(10);
			const offset = tone ? TABLE.dot + TABLE.dotGap : 0;
			const height = Math.max(doc.heightOfString(value, { width: valueWidth - offset }), 12);
			this.ensure(height + 8);
			const y = doc.y;
			doc.font(REGULAR).fontSize(9.5).fillColor(COLOURS.muted).text(pdfText(detail.label, 100), PAGE.margin, y, { width: labelWidth - 12 });
			if (tone) this.dot(valueX, y + 3.5, tone);
			doc.font(REGULAR).fontSize(10).fillColor(COLOURS.text).text(value, valueX + offset, y, { width: valueWidth - offset });
			doc.y = y + height + 8;
		}

		doc.y += 14;
		const notice = pdfText(model.notice.text, 4_000);
		const pad = 12;
		doc.font(REGULAR).fontSize(9.5);
		const bodyHeight = doc.heightOfString(notice, { width: CONTENT_WIDTH - 2 * pad });
		doc.font(BOLD).fontSize(10.5);
		const titleHeight = doc.heightOfString(pdfText(model.notice.title, 200), { width: CONTENT_WIDTH - 2 * pad });
		const boxHeight = titleHeight + bodyHeight + 2 * pad + 4;
		this.ensure(boxHeight);
		const top = doc.y;
		doc.save().roundedRect(PAGE.margin, top, CONTENT_WIDTH, boxHeight, 6).fillAndStroke(COLOURS.note, COLOURS.noteLine).restore();
		doc.font(BOLD).fontSize(10.5).fillColor(COLOURS.text).text(pdfText(model.notice.title, 200), PAGE.margin + pad, top + pad, { width: CONTENT_WIDTH - 2 * pad });
		doc.y += 4;
		doc.font(REGULAR).fontSize(9.5).fillColor(COLOURS.text).text(notice, PAGE.margin + pad, doc.y, { width: CONTENT_WIDTH - 2 * pad });
		doc.y = top + boxHeight;
	}

	/** Lays out the contents page now; its page numbers are written once the sections are drawn. */
	contentsPage() {
		this.doc.addPage();
		return this.pageNumber();
	}

	contents(page: number) {
		const { doc, model, m } = this;
		doc.switchToPage(page - 1);
		doc.y = PAGE.top;
		this.text(m.EVIDENCE_REPORT_CONTENTS, { font: BOLD, size: 16, gap: 14 });
		const numberWidth = 40;
		model.sections.forEach((section, i) => {
			const label = `${i + 1}.  ${pdfText(section.title, 200)}`;
			const target = this.sectionPages.get(section.id) ?? 0;
			const y = doc.y;
			doc.font(REGULAR).fontSize(11).fillColor(COLOURS.text);
			doc.text(label, PAGE.margin, y, { width: CONTENT_WIDTH - numberWidth, goTo: section.id });
			doc.text(String(target), PAGE.margin + CONTENT_WIDTH - numberWidth, y, { width: numberWidth, align: "right", goTo: section.id });
			doc.save()
				.moveTo(PAGE.margin, y + 16)
				.lineTo(PAGE.margin + CONTENT_WIDTH, y + 16)
				.lineWidth(0.5)
				.strokeColor(COLOURS.line)
				.stroke()
				.restore();
			doc.y = y + 24;
		});
	}

	section(section: ReportSection, index: number, first: boolean) {
		const { doc } = this;
		if (first) doc.addPage();
		else {
			doc.y += 18;
			// A heading never sits alone at the foot of a page.
			this.ensure(120);
		}
		this.sectionPages.set(section.id, this.pageNumber());
		doc.addNamedDestination(section.id, "XYZ", PAGE.margin, doc.y, null);
		doc.outline.addItem(pdfText(section.title, 200));
		const title = `${index + 1}. ${pdfText(section.title, 200)}`;
		this.text(title, { font: BOLD, size: 14, gap: 6 });
		if (section.summary !== null) this.text(pdfText(section.summary, 4_000), { colour: COLOURS.muted, gap: 6 });
		if (section.table) this.table(section.table, title);
		if (section.list) {
			for (const item of section.list) {
				this.ensure(14);
				this.text(`•  ${pdfText(item, 300)}`, { size: 9.5, gap: 2 });
			}
			doc.y += 6;
		}
		if (section.footnote !== null) this.text(pdfText(section.footnote, 4_000), { colour: COLOURS.muted, size: 9 });
	}

	private table(table: ReportTable, title: string) {
		const { doc, m } = this;
		if (!table.rows.length) {
			this.text(m.EVIDENCE_REPORT_NONE, { colour: COLOURS.muted, gap: 6 });
			return;
		}
		const headers = table.headers.map((h) => pdfText(h, 200));
		const rows = table.rows.map((row) => row.map((cell) => this.cell(cell)));
		const widths = this.columnWidths(table.widths, headers, rows);
		const xs = widths.map((_, i) => PAGE.margin + widths.slice(0, i).reduce((n, w) => n + w, 0));
		const inner = (i: number) => widths[i] - 2 * TABLE.pad;

		doc.font(BOLD).fontSize(TABLE.size);
		const headerHeight = Math.max(...headers.map((h, i) => doc.heightOfString(h, { width: inner(i) }))) + 2 * TABLE.pad;
		// The tallest a row may be: a page under a header. Taller cells are cut, with an ellipsis.
		const maxRow = this.bottom - PAGE.top - headerHeight - 24;

		const header = () => {
			const y = doc.y;
			doc.save().rect(PAGE.margin, y, CONTENT_WIDTH, headerHeight).fill(COLOURS.head).restore();
			doc.font(BOLD).fontSize(TABLE.size).fillColor(COLOURS.text);
			headers.forEach((h, i) => doc.text(h, xs[i] + TABLE.pad, y + TABLE.pad, { width: inner(i) }));
			this.rule(y + headerHeight, 0.75);
			doc.y = y + headerHeight;
		};

		doc.y += 2;
		this.ensure(headerHeight + 30);
		header();
		for (const cells of rows) {
			doc.font(REGULAR).fontSize(TABLE.size);
			const height = Math.min(
				maxRow,
				Math.max(...cells.map((c, i) => doc.heightOfString(c.text || " ", { width: inner(i) - c.offset }))) + 2 * TABLE.pad
			);
			if (doc.y + height > this.bottom) {
				doc.addPage();
				this.text(m.EVIDENCE_REPORT_CONTINUED(title), { size: 8.5, colour: COLOURS.muted, gap: 4 });
				header();
			}
			const y = doc.y;
			cells.forEach((c, i) => {
				if (c.tone) this.dot(xs[i] + TABLE.pad, y + TABLE.pad + 2.5, c.tone);
				doc.font(REGULAR).fontSize(TABLE.size).fillColor(COLOURS.text);
				doc.text(c.text, xs[i] + TABLE.pad + c.offset, y + TABLE.pad, { width: inner(i) - c.offset, height: height - 2 * TABLE.pad, ellipsis: true });
			});
			this.rule(y + height, 0.4);
			doc.y = y + height;
		}
		doc.y += 4;
		if (table.truncated) this.text(pdfText(table.truncated, 500), { size: 8.5, colour: COLOURS.muted, gap: 4 });
	}

	/**
	 * Each column gets room for its longest word (so a date or a header is
	 * not broken mid-word), then a share of what is left by the model's
	 * weights. When the words alone do not fit, every column shrinks alike.
	 */
	private columnWidths(weights: number[], headers: string[], rows: { text: string; offset: number }[][]): number[] {
		const { doc } = this;
		const longest = (text: string) => Math.min(CONTENT_WIDTH * 0.3, Math.max(0, ...text.split(/\s+/).map((word) => doc.widthOfString(word))));
		doc.font(BOLD).fontSize(TABLE.size);
		const least = headers.map((h) => longest(h));
		doc.font(REGULAR).fontSize(TABLE.size);
		for (const row of rows) row.forEach((c, i) => (least[i] = Math.max(least[i] ?? 0, longest(c.text) + c.offset)));
		const minimum = least.map((w) => w + 2 * TABLE.pad + 1);
		const needed = minimum.reduce((n, w) => n + w, 0);
		if (needed >= CONTENT_WIDTH) return minimum.map((w) => (w / needed) * CONTENT_WIDTH);
		const total = weights.reduce((n, w) => n + w, 0);
		return minimum.map((w, i) => w + ((CONTENT_WIDTH - needed) * (weights[i] ?? 1)) / total);
	}

	private cell(cell: ReportCell): { text: string; tone: ReportTone | null; offset: number } {
		const tone = typeof cell === "object" ? cell.tone : null;
		return { text: pdfText(cellText(cell)), tone, offset: tone ? TABLE.dot + TABLE.dotGap : 0 };
	}

	private rule(y: number, width: number) {
		this.doc.save().moveTo(PAGE.margin, y).lineTo(PAGE.margin + CONTENT_WIDTH, y).lineWidth(width).strokeColor(COLOURS.line).stroke().restore();
	}

	/** The package id and page number on every page, in the bottom margin. */
	footers() {
		const { doc, m, model } = this;
		const range = doc.bufferedPageRange();
		// SHIELD: impact assessments — a single assessment's report names itself, not a package.
		const left = pdfText(model.footer ?? m.EVIDENCE_REPORT_FOOTER(model.packageId), 200);
		for (let i = range.start; i < range.start + range.count; i++) {
			doc.switchToPage(i);
			const margin = doc.page.margins.bottom;
			// Text in the margin would otherwise start a new page.
			doc.page.margins.bottom = 0;
			const y = PAGE.height - PAGE.bottom + 24;
			doc.save()
				.moveTo(PAGE.margin, y - 8)
				.lineTo(PAGE.margin + CONTENT_WIDTH, y - 8)
				.lineWidth(0.5)
				.strokeColor(COLOURS.line)
				.stroke()
				.restore();
			doc.font(REGULAR).fontSize(8).fillColor(COLOURS.muted);
			doc.text(left, PAGE.margin, y, { width: CONTENT_WIDTH * 0.7, lineBreak: false });
			doc.text(m.EVIDENCE_REPORT_PAGE(i + 1, range.count), PAGE.margin + CONTENT_WIDTH * 0.7, y, { width: CONTENT_WIDTH * 0.3, align: "right", lineBreak: false });
			doc.page.margins.bottom = margin;
		}
	}
}

/** report.pdf's bytes, from the same model as report.html. */
export function renderReportPdf(model: ReportModel, generatedAt: Date): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		let report: ReportPdf;
		try {
			report = new ReportPdf(model, generatedAt);
		} catch (err) {
			reject(err);
			return;
		}
		const { doc } = report;
		const chunks: Buffer[] = [];
		let bytes = 0;
		let failed = false;
		doc.on("data", (chunk: Buffer) => {
			if (failed) return;
			bytes += chunk.length;
			if (bytes > REPORT_PDF_MAX_BYTES) {
				failed = true;
				chunks.length = 0;
				reject(new ReportPdfTooLargeError("report.pdf would be too large"));
				return;
			}
			chunks.push(chunk);
		});
		doc.on("end", () => {
			if (!failed) resolve(new Uint8Array(Buffer.concat(chunks)));
		});
		doc.on("error", (err: Error) => {
			failed = true;
			reject(err);
		});
		try {
			report.cover();
			const contentsPage = report.contentsPage();
			model.sections.forEach((section, i) => report.section(section, i, i === 0));
			report.contents(contentsPage);
			report.footers();
			doc.end();
		} catch (err) {
			failed = true;
			reject(err);
		}
	});
}
