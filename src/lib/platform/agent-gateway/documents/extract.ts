import { DocumentSourceError, type DocContent } from "./types";

// Turning a downloaded file into text an agent can read.
//
// Plain text formats as they are; PDF and Word documents extracted; anything
// else refused by name rather than handed over as bytes the model cannot use.

export const MAX_TEXT_CHARS = 200_000;

const TEXT_TYPES = [/^text\//, /json$/, /xml$/, /yaml$/, /csv$/, /javascript$/, /markdown$/];
const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|ya?ml|xml|html?|log|ini|toml|sql|py|ts|js|go|java|rs|rb|sh)$/i;

function stripHtml(html: string): string {
	return html
		.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
		.replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/[ \t]+/g, " ")
		.replace(/\n\s*\n+/g, "\n\n")
		.trim();
}

export async function extractText(content: DocContent): Promise<string> {
	const type = content.mimeType.toLowerCase();
	const name = content.name.toLowerCase();
	let text: string;
	if (type === "application/pdf" || name.endsWith(".pdf")) {
		const { extractText: pdfText, getDocumentProxy } = await import("unpdf");
		const pdf = await getDocumentProxy(new Uint8Array(content.data));
		const { text: pages } = await pdfText(pdf, { mergePages: true });
		text = Array.isArray(pages) ? pages.join("\n\n") : pages;
	} else if (
		type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
		name.endsWith(".docx")
	) {
		const mammoth = await import("mammoth");
		text = (await mammoth.extractRawText({ buffer: content.data })).value;
	} else if (type.includes("html") || /\.html?$/.test(name)) {
		text = stripHtml(content.data.toString("utf8"));
	} else if (TEXT_TYPES.some((re) => re.test(type)) || TEXT_EXTENSIONS.test(name)) {
		text = content.data.toString("utf8");
	} else {
		throw new DocumentSourceError(
			`${content.name} is a ${content.mimeType || "binary"} file, which cannot be read as text. Supported: text, Markdown, CSV, JSON, HTML, PDF, Word (.docx), and Google Docs, Sheets and Slides.`
		);
	}
	return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n…[truncated by Shield360]` : text;
}
