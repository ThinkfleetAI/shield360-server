import { EMAIL_SAFETY_LIMITS as L, type AttachmentInput, type EmailInput, type LinkInput, type LinkSource } from "./types";

// SHIELD: email safety — what the add-in sends, checked. Anything not listed
// here is ignored and never reaches analysis or storage. Lengths and counts
// are capped; a malformed field makes the request invalid rather than being
// guessed at.

const str = (v: unknown, max: number): string | null => (typeof v === "string" ? v.slice(0, max) : null);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ADDRESS = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/;
const SOURCES: LinkSource[] = ["body", "attachment", "qr"];

function parseLinks(v: unknown): LinkInput[] | null {
	if (v === undefined) return [];
	if (!Array.isArray(v)) return null;
	const out: LinkInput[] = [];
	for (const item of v.slice(0, L.links * 2)) {
		if (!isObj(item)) return null;
		const href = str(item.href, L.hrefChars);
		if (!href) return null;
		const text = item.text === undefined ? undefined : str(item.text, L.linkTextChars) ?? undefined;
		const source = SOURCES.includes(item.source as LinkSource) ? (item.source as LinkSource) : "body";
		out.push({ href, ...(text ? { text } : {}), source });
	}
	return out;
}

function parseAttachments(v: unknown): AttachmentInput[] | null {
	if (v === undefined) return [];
	if (!Array.isArray(v)) return null;
	const out: AttachmentInput[] = [];
	for (const item of v.slice(0, L.attachments)) {
		if (!isObj(item)) return null;
		const name = str(item.name, 255);
		if (name === null) return null;
		const flags = isObj(item.flags) ? { macro: item.flags.macro === true, encrypted: item.flags.encrypted === true, htmlSmuggling: item.flags.htmlSmuggling === true } : undefined;
		const sha256 = typeof item.sha256 === "string" && /^[a-f0-9]{64}$/i.test(item.sha256) ? item.sha256.toLowerCase() : undefined;
		out.push({
			name,
			...(typeof item.contentType === "string" ? { contentType: item.contentType.slice(0, 120) } : {}),
			...(typeof item.size === "number" && Number.isFinite(item.size) && item.size >= 0 ? { size: Math.floor(item.size) } : {}),
			...(item.inline === true ? { inline: true } : {}),
			...(flags ? { flags } : {}),
			...(sha256 ? { sha256 } : {}),
		});
	}
	return out;
}

function parseHeaderValues(v: unknown): string[] | undefined | null {
	if (v === undefined) return undefined;
	if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return null;
	return (v as string[]).slice(0, L.headerValues).map((x) => x.slice(0, L.headerChars));
}

/** The email the add-in sent, or null when it is not one. */
export function parseEmailInput(body: unknown): EmailInput | null {
	if (!isObj(body) || !isObj(body.from)) return null;
	const address = str(body.from.address, 320)?.trim().toLowerCase() ?? "";
	if (!ADDRESS.test(address)) return null;
	const name = str(body.from.name, 200) ?? "";
	const subject = str(body.subject, L.subjectChars);
	const text = str(body.body, L.bodyChars);
	if (subject === null || text === null) return null;
	const replyTo = body.replyTo === undefined ? [] : Array.isArray(body.replyTo) ? body.replyTo.filter((r): r is string => typeof r === "string" && ADDRESS.test(r.trim())).slice(0, 10).map((r) => r.trim().toLowerCase()) : null;
	const links = parseLinks(body.links);
	const attachments = parseAttachments(body.attachments);
	const auth = parseHeaderValues(body.authenticationResults);
	if (replyTo === null || links === null || attachments === null || auth === null) return null;
	const returnPath = str(body.returnPath, 320) ?? undefined;
	const receivedSpf = str(body.receivedSpf, L.headerChars) ?? undefined;
	const internetMessageId = str(body.internetMessageId, 500) ?? undefined;
	return {
		from: { name, address },
		replyTo,
		...(returnPath ? { returnPath } : {}),
		...(auth ? { authenticationResults: auth } : {}),
		...(receivedSpf ? { receivedSpf } : {}),
		subject,
		body: text,
		links,
		attachments,
		...(internetMessageId ? { internetMessageId } : {}),
		...(body.isCalendarInvite === true ? { isCalendarInvite: true } : {}),
		...(typeof body.imageCount === "number" && Number.isFinite(body.imageCount) ? { imageCount: Math.max(0, Math.min(1000, Math.floor(body.imageCount))) } : {}),
	};
}

/** A pasted link, or null. */
export function parseLinkInput(body: unknown): string | null {
	if (!isObj(body)) return null;
	const href = str(body.url, L.hrefChars)?.trim();
	return href ? href : null;
}
