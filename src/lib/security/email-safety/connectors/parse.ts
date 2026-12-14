import { maskPersonalData, maskText } from "@/lib/platform/retention/sensitive";
import { EMAIL_SAFETY_LIMITS as L, type AttachmentInput, type EmailInput, type LinkInput } from "../types";

// SHIELD: email connectors — one provider message turned into what the shared
// engine reads (EmailInput), in memory. The body is masked here (credentials
// and personal data replaced with tokens) before anything else sees it; the
// links are read from the HTML before masking, and the engine keeps only
// their scheme, host and path. Only the headers the checks use are kept:
// Authentication-Results, ARC-Authentication-Results, Received-SPF and
// Return-Path. Nothing here is stored.

export type RawMessage = {
	id: string;
	internetMessageId?: string;
	from: { name: string; address: string };
	replyTo: string[];
	headers: { name: string; value: string }[];
	subject: string;
	html: string;
	text: string;
	attachments: { name: string; contentType?: string; size?: number; inline?: boolean }[];
	isCalendarInvite?: boolean;
	/** The provider's categories or labels, as found. */
	labels?: string[];
};

/** Longest HTML read for links. */
const HTML_CHARS = 400_000;
const HREF = /\bhref\s*=\s*(?:"([^"]{0,4096})"|'([^']{0,4096})'|([^\s"'>]{1,4096}))/i;
const BARE_URL = /\bhttps?:\/\/[^\s<>"')\]]{1,2048}/gi;
const IMG = /<img\b/gi;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6}|#39);/gi, (all, e: string) => {
		const key = e.toLowerCase();
		if (ENTITIES[key] !== undefined) return ENTITIES[key];
		if (key.startsWith("#x")) return safeChar(parseInt(key.slice(2), 16)) ?? all;
		if (key.startsWith("#")) return safeChar(parseInt(key.slice(1), 10)) ?? all;
		return all;
	});
}

const safeChar = (code: number) => (Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : null);

/** Text of an HTML fragment: tags, scripts and styles out, entities decoded, whitespace collapsed. */
/** Drops <script>, <style> and <head> blocks with plain index scans (no backtracking). */
function dropBlocks(html: string): string {
	let out = "";
	let i = 0;
	const lower = html.toLowerCase();
	for (;;) {
		const starts = ["<script", "<style", "<head"].map((t) => [t, lower.indexOf(t, i)] as const).filter(([, at]) => at >= 0);
		if (!starts.length) return out + html.slice(i);
		const [tag, at] = starts.reduce((a, b) => (b[1] < a[1] ? b : a));
		out += `${html.slice(i, at)} `;
		const end = lower.indexOf(`</${tag.slice(1)}`, at);
		if (end < 0) return out;
		const close = lower.indexOf(">", end);
		if (close < 0) return out;
		i = close + 1;
	}
}

export function htmlToText(html: string): string {
	return decodeEntities(
		dropBlocks(html.slice(0, HTML_CHARS))
			.replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
			.replace(/<[^>]{0,4000}>/g, " ")
	)
		.replace(/[ \t\f\v ]+/g, " ")
		.replace(/\n\s*\n+/g, "\n")
		.trim();
}

/** Anchor tags by index scans: each <a …>…</a>, its attributes and inner HTML (cut at 2,000 characters). */
function anchors(html: string): { attrs: string; inner: string }[] {
	const out: { attrs: string; inner: string }[] = [];
	const lower = html.toLowerCase();
	let i = 0;
	while (out.length < L.links * 2) {
		const at = lower.indexOf("<a", i);
		if (at < 0) break;
		const next = lower.charAt(at + 2);
		if (next !== " " && next !== "\n" && next !== "\t" && next !== "\r") {
			i = at + 2;
			continue;
		}
		const tagEnd = lower.indexOf(">", at);
		if (tagEnd < 0) break;
		const close = lower.indexOf("</a", tagEnd);
		const innerEnd = close < 0 ? Math.min(html.length, tagEnd + 1 + 2000) : close;
		out.push({ attrs: html.slice(at + 2, Math.min(tagEnd, at + 4002)), inner: html.slice(tagEnd + 1, Math.min(innerEnd, tagEnd + 1 + 2000)) });
		i = close < 0 ? tagEnd + 1 : close + 3;
	}
	return out;
}

/** Every link in the body: anchors with their text, then bare addresses in the text. */
export function extractLinks(html: string, text: string): LinkInput[] {
	const out: LinkInput[] = [];
	const seen = new Set<string>();
	const push = (href: string, shown?: string) => {
		const h = decodeEntities(href.trim()).slice(0, L.hrefChars);
		if (!h || h.startsWith("#") || /^mailto:/i.test(h) || /^cid:/i.test(h)) return;
		const key = `${h}|${shown ?? ""}`;
		if (seen.has(key) || out.length >= L.links) return;
		seen.add(key);
		out.push({ href: h, ...(shown ? { text: shown.slice(0, L.linkTextChars) } : {}), source: "body" });
	};
	const body = html.slice(0, HTML_CHARS);
	for (const a of anchors(body)) {
		const href = HREF.exec(a.attrs);
		const value = href?.[1] ?? href?.[2] ?? href?.[3];
		if (value) push(value, htmlToText(a.inner).slice(0, L.linkTextChars) || undefined);
	}
	const plain = html ? htmlToText(body) : text;
	for (const m of plain.slice(0, HTML_CHARS).matchAll(BARE_URL)) push(m[0]);
	return out;
}

const HEADERS_KEPT = new Set(["authentication-results", "arc-authentication-results", "received-spf", "return-path"]);

/** The few headers the sender checks read; everything else is dropped. */
export function keptHeaders(headers: RawMessage["headers"]): { authenticationResults: string[]; receivedSpf?: string; returnPath?: string } {
	const auth: string[] = [];
	let receivedSpf: string | undefined;
	let returnPath: string | undefined;
	for (const h of headers.slice(0, 400)) {
		const name = h.name.toLowerCase();
		if (!HEADERS_KEPT.has(name)) continue;
		const value = h.value.slice(0, L.headerChars);
		if (name === "received-spf") receivedSpf ??= value;
		else if (name === "return-path") returnPath ??= value.replace(/^<|>$/g, "").trim();
		else if (auth.length < L.headerValues) auth.push(value);
	}
	return { authenticationResults: auth, ...(receivedSpf ? { receivedSpf } : {}), ...(returnPath ? { returnPath } : {}) };
}

/** Masks a body for analysis (and, only when the organization opted in, for keeping encrypted). */
export function maskBody(text: string, key?: string | null): string {
	return maskPersonalData(maskText(text.slice(0, L.bodyChars * 2), key), key).slice(0, L.bodyChars);
}

/** The engine's input. The masked body exists only in the returned object, which the caller drops after analysis. */
export function toEmailInput(m: RawMessage, maskKey?: string | null): EmailInput {
	const links = extractLinks(m.html, m.text);
	const bodyText = m.html ? htmlToText(m.html) : m.text;
	const attachments: AttachmentInput[] = m.attachments.slice(0, L.attachments).map((a) => ({
		name: a.name.slice(0, 255),
		...(a.contentType ? { contentType: a.contentType.slice(0, 120) } : {}),
		...(typeof a.size === "number" && a.size >= 0 ? { size: a.size } : {}),
		...(a.inline ? { inline: true } : {}),
	}));
	const images = (m.html.slice(0, HTML_CHARS).match(IMG)?.length ?? 0) + attachments.filter((a) => a.inline && /^image\//i.test(a.contentType ?? "")).length;
	const h = keptHeaders(m.headers);
	return {
		from: { name: m.from.name.slice(0, 200), address: m.from.address.slice(0, 320) },
		replyTo: m.replyTo.slice(0, 5).map((r) => r.slice(0, 320)),
		...(h.returnPath ? { returnPath: h.returnPath.slice(0, 320) } : {}),
		authenticationResults: h.authenticationResults,
		...(h.receivedSpf ? { receivedSpf: h.receivedSpf } : {}),
		subject: maskText(m.subject.slice(0, L.subjectChars), maskKey),
		body: maskBody(bodyText, maskKey),
		links,
		attachments,
		...(m.internetMessageId ? { internetMessageId: m.internetMessageId.slice(0, 998) } : {}),
		...(m.isCalendarInvite ? { isCalendarInvite: true } : {}),
		imageCount: images,
	};
}

/** "Name <a@b>" or "a@b" → the parts. */
export function parseAddress(value: string): { name: string; address: string } {
	const v = value.trim();
	const m = /^(?:"?([^"<]*)"?\s*)?<([^<>\s]+@[^<>\s]+)>$/.exec(v);
	if (m) return { name: (m[1] ?? "").trim(), address: m[2].toLowerCase() };
	return { name: "", address: v.toLowerCase() };
}
