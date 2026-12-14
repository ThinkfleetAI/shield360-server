/**
 * @jest-environment node
 *
 * SHIELD: evidence packages — report.pdf. Drawn from the same model as
 * report.html: a valid PDF that PDF.js reads back with the cover facts, the
 * not-a-certification statement, a contents page and every section in the
 * HTML's order; a footer with the package id and page number on every page;
 * long tables run onto further pages with their header repeated, and stop at
 * the same row limits as the HTML; customer text is drawn as text, with
 * characters the font lacks replaced rather than crashing the render; and no
 * scripts, links out or other actions are written.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));

import { inflateSync } from "node:zlib";
import getMessage from "@/constants/messages";
import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { REPORT_FONT_RANGES, REPORT_FONT_REGULAR_BASE64, REPORT_FONT_BOLD_BASE64 } from "@/lib/platform/governance/evidence-package/report-font";
import { buildReportModel, REPORT_ROW_LIMITS } from "@/lib/platform/governance/evidence-package/report-model";
import { pdfText, REPORT_PDF_MAX_CELL_CHARS, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import { readPdf, sampleReportInput, squash } from "../../../../../../test-support/evidence-package";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const m = getMessage();

async function render(input = sampleReportInput()) {
	const model = buildReportModel(input);
	const bytes = await renderReportPdf(model, NOW);
	return { model, bytes, ...readPdf(bytes) };
}

/** The PDF's objects with their streams inflated, to look for what must never be written. */
function rawObjects(bytes: Uint8Array): string {
	const text = Buffer.from(bytes).toString("latin1");
	const parts = [text];
	const streams = /stream\r?\n/g;
	let match: RegExpExecArray | null;
	while ((match = streams.exec(text))) {
		const start = match.index + match[0].length;
		const end = text.indexOf("endstream", start);
		try {
			parts.push(inflateSync(Buffer.from(text.slice(start, end), "latin1")).toString("latin1"));
		} catch {
			// Not deflated (a font program); the outer text has it.
		}
	}
	return parts.join("\n");
}

describe("report.pdf", () => {
	it("is a PDF that reads back with the cover facts, the not-a-certification statement and every section", async () => {
		const { bytes, pages, info } = await render();
		expect(Buffer.from(bytes.subarray(0, 8)).toString("latin1")).toBe("%PDF-1.7");
		expect(Buffer.from(bytes.subarray(bytes.length - 6)).toString("latin1")).toContain("%%EOF");
		expect(info).toEqual(expect.objectContaining({ Title: m.EVIDENCE_REPORT_TITLE("ISO/IEC 42001"), Language: "en", CreationDate: "D:20261010120000Z" }));

		const cover = squash(pages[0]);
		for (const text of [
			m.EVIDENCE_REPORT_TITLE("ISO/IEC 42001"),
			"evp_sample0001",
			"Acme Ltd",
			// SHIELD: the environment by name and a readable UTC time; ids stay in the manifest.
			"Payments / production",
			m.EVIDENCE_PERIOD("2026-07-01", "2026-09-29"),
			"Oct 10, 2026, 12:00 UTC",
			m.EVIDENCE_REPORT_SIGNED("2026-10"),
			m.EVIDENCE_NOT_CERTIFICATION_TITLE,
			m.EVIDENCE_NOT_CERTIFICATION,
		]) {
			expect(cover).toContain(squash(text));
		}
		expect(cover).not.toContain("cfg_a");
		expect(cover).not.toContain("user_a");
		expect(cover).not.toContain("2026-10-10T12:00:00.000Z");

		const all = squash(pages.join("\n"));
		expect(all).toContain("A.2.2");
		expect(all).toContain(m.CONTROLS_STATUS_LABELS.gap);
		for (const header of m.EVIDENCE_REPORT_RISK_HEADERS) expect(all).toContain(header);
	});

	it("says so on the cover when the package is unsigned", async () => {
		const { pages } = await render(sampleReportInput({ signed: false }));
		expect(squash(pages[0])).toContain(squash(m.EVIDENCE_REPORT_UNSIGNED));
	});

	it("has a contents page and the sections in report.html's order, each starting on the page the contents give", async () => {
		const input = sampleReportInput({ risks: 120 });
		const { model, pages } = await render(input);
		const contents = squash(pages[1]);
		expect(contents.startsWith(m.EVIDENCE_REPORT_CONTENTS)).toBe(true);

		const html = renderReportHtml(model);
		const titles = model.sections.map((s) => s.title);
		const inHtml = titles.map((t) => html.indexOf(`>${t}</h2>`));
		expect([...inHtml].sort((a, b) => a - b)).toEqual(inHtml);
		expect(inHtml.every((i) => i > 0)).toBe(true);

		titles.forEach((title, i) => {
			const heading = `${i + 1}. ${title}`;
			const listed = new RegExp(`${i + 1}\\. ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)`).exec(contents);
			expect(listed).not.toBeNull();
			const page = Number(listed![1]);
			expect(squash(pages[page - 1])).toContain(heading);
		});
		// And in the same order through the document.
		const body = squash(pages.slice(2).join("\n"));
		const positions = titles.map((t, i) => body.indexOf(`${i + 1}. ${t}`));
		expect(positions.every((p) => p >= 0)).toBe(true);
		expect([...positions].sort((a, b) => a - b)).toEqual(positions);
	});

	it("puts the package id and the page number in the footer of every page", async () => {
		const { pages } = await render();
		pages.forEach((page, i) => {
			const text = squash(page);
			expect(text).toContain(m.EVIDENCE_REPORT_FOOTER("evp_sample0001"));
			expect(text).toContain(m.EVIDENCE_REPORT_PAGE(i + 1, pages.length));
		});
	});

	it("runs a long table onto further pages with its header repeated, and stops at the HTML's row limit", async () => {
		const { model, pages } = await render(sampleReportInput({ risks: 450, findings: 520 }));
		const risks = model.sections.find((s) => s.id === "risks")!;
		expect(risks.table!.rows).toHaveLength(REPORT_ROW_LIMITS.risks);
		expect(risks.table!.truncated).toBe(m.EVIDENCE_REPORT_ROWS_SHOWN(REPORT_ROW_LIMITS.risks, 450, "risk-register.csv"));
		expect(model.sections.find((s) => s.id === "findings")!.table!.rows).toHaveLength(REPORT_ROW_LIMITS.findings);

		const continued = pages.filter((p) => squash(p).includes(m.EVIDENCE_REPORT_CONTINUED(`2. ${m.EVIDENCE_REPORT_RISKS}`)));
		expect(continued.length).toBeGreaterThan(3);
		for (const page of continued) expect(squash(page)).toContain(m.EVIDENCE_REPORT_RISK_HEADERS.join(" "));
		const all = squash(pages.join("\n"));
		expect(all).toContain("Risk 200: model output used without review");
		expect(all).not.toContain("Risk 201: model output");
		expect(all).toContain(risks.table!.truncated!);
		expect(pages.length).toBeGreaterThan(20);
	});

	it("draws customer text as text: markup and PDF operators come back as written, and no action is written", async () => {
		const { bytes, pages } = await render();
		const all = squash(pages.join("\n"));
		expect(all).toContain(`Prompt injection via "tool" output <img src=x onerror=alert(1)> ) Tj /JavaScript (app.alert(1)) BT ET`);
		expect(all).toContain("=cmd|' /C calc'!A0");
		const raw = rawObjects(bytes);
		for (const forbidden of ["/JavaScript", "/JS ", "/URI", "/Launch", "/OpenAction", "/AA ", "/EmbeddedFile", "/SubmitForm", "/ImportData"]) {
			expect(raw).not.toContain(forbidden);
		}
		// The table of contents links inside the document only.
		expect(raw).toContain("/S /GoTo");
	});

	it("replaces characters the font cannot show instead of failing, and keeps the ones it can", async () => {
		const input = sampleReportInput();
		input.environment.organisationName = "Zoë & Łódź GmbH ✓ 中文 עברית 🚀";
		input.risks.rows.push({ title: `${"x".repeat(50_000)}${"\uD800".repeat(10)}`, level: "high", status: "open", owner: "‮evil‬", score: 1 });
		input.findings.rows[0].title = "Tab\there, null\u0000here, line separator";
		const { pages } = await render(input);
		const cover = squash(pages[0]);
		expect(cover).toContain("Zoë & Łódź GmbH ? ?? ????? ?");
		const all = squash(pages.join("\n"));
		expect(all).toContain("Zoë's Łódź café — naïve façade “quoted”");
		expect(all).toContain("Tab here, null here, line separator");
	});

	it("is the same bytes for the same model and time", async () => {
		const model = buildReportModel(sampleReportInput());
		const [a, b] = await Promise.all([renderReportPdf(model, NOW), renderReportPdf(model, NOW)]);
		expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
	});
});

describe("pdfText", () => {
	it("keeps Latin text, drops accents the font lacks, and replaces the rest", () => {
		expect(pdfText("Café Zoë Łódź – “ok” €5")).toBe("Café Zoë Łódź – “ok” €5");
		expect(pdfText("Tiếng Việt")).toBe("Tieng Viet");
		expect(pdfText("中文🚀")).toBe("???");
		expect(pdfText("a\u0000b\u0007c\td\ne\u0085f")).toBe("a b c d\ne f");
		expect(pdfText("lone \uD800 surrogate")).toBe("lone ? surrogate");
		expect(pdfText(null)).toBe("");
		expect(pdfText(42)).toBe("42");
	});

	it("cuts a cell at the limit, without first normalizing a much longer string", () => {
		const out = pdfText("y".repeat(REPORT_PDF_MAX_CELL_CHARS * 50));
		expect(out).toHaveLength(REPORT_PDF_MAX_CELL_CHARS + 1);
		expect(out.endsWith("…")).toBe(true);
	});

	it("lists only code points the embedded fonts have glyphs for", () => {
		// fontkit comes with pdfkit; it reads the fonts the way pdfkit does.
		const fontkit = require("fontkit");
		for (const data of [REPORT_FONT_REGULAR_BASE64, REPORT_FONT_BOLD_BASE64]) {
			const font = fontkit.create(Buffer.from(data, "base64"));
			for (const [from, to] of REPORT_FONT_RANGES) {
				for (let cp = from; cp <= to; cp++) {
					if (cp === 0xad) continue; // soft hyphen: drawn as nothing
					expect([cp, font.hasGlyphForCodePoint(cp)]).toEqual([cp, true]);
				}
			}
		}
	});
});
