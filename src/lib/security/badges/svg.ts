// SHIELD: "Secured by Shield360" badge — the image.
//
// A static SVG: a padlock and two text runs on two coloured boxes, no script, no links, no
// external references, no fonts to fetch. Text is escaped and limited to what
// we produced (the labels and a date), never anything the owner typed.

const escapeXml = (value: string) =>
	value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** An approximate width of `text` at 11px Verdana, enough to size a box. */
export function textWidth(text: string): number {
	let width = 0;
	for (const ch of text) {
		if (/[ilI.,:;'|!]/.test(ch)) width += 3.6;
		else if (/[mwMW@]/.test(ch)) width += 10.5;
		else if (/[A-Z0-9]/.test(ch)) width += 7.6;
		else if (ch === " ") width += 3.9;
		else width += 6.6;
	}
	return Math.ceil(width);
}

export type BadgeImage = { left: string; right: string; tone: "verified" | "neutral"; title: string };

const COLOURS = {
	left: "#1c1917",
	verified: "#047857",
	neutral: "#78716c",
	lockVerified: "#34d399",
	lockNeutral: "#d6d3d1",
};

const LOCK_WIDTH = 12;
const LOCK_GAP = 6;

/** A padlock drawn from plain shapes, 12 wide and 16 tall, its top-left at (x, 6). */
function lockSvg(x: number, colour: string): string {
	return [
		`<g aria-hidden="true">`,
		`<path d="M${x + 3} 12V9.5a3 3 0 0 1 6 0V12" fill="none" stroke="${colour}" stroke-width="2"/>`,
		`<rect x="${x}" y="12" width="${LOCK_WIDTH}" height="10" rx="2" fill="${colour}"/>`,
		`<circle cx="${x + LOCK_WIDTH / 2}" cy="16.5" r="1.4" fill="${COLOURS.left}"/>`,
		`<rect x="${x + LOCK_WIDTH / 2 - 0.6}" y="16.5" width="1.2" height="3" fill="${COLOURS.left}"/>`,
		`</g>`,
	].join("");
}

/** The badge as SVG text. */
export function renderBadgeSvg(image: BadgeImage): string {
	const pad = 10;
	const height = 28;
	const leftText = textWidth(image.left);
	const leftWidth = leftText + LOCK_WIDTH + LOCK_GAP + pad * 2;
	const rightWidth = textWidth(image.right) + pad * 2;
	const width = leftWidth + rightWidth;
	const verified = image.tone === "verified";
	const right = verified ? COLOURS.verified : COLOURS.neutral;
	const title = escapeXml(image.title);
	return [
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">`,
		`<title>${title}</title>`,
		`<rect width="${leftWidth}" height="${height}" rx="4" fill="${COLOURS.left}"/>`,
		`<rect x="${leftWidth - 4}" width="${rightWidth + 4}" height="${height}" rx="4" fill="${right}"/>`,
		`<rect x="${leftWidth - 4}" width="4" height="${height}" fill="${right}"/>`,
		lockSvg(pad, verified ? COLOURS.lockVerified : COLOURS.lockNeutral),
		`<g fill="#ffffff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-anchor="middle">`,
		`<text x="${pad + LOCK_WIDTH + LOCK_GAP + leftText / 2}" y="18">${escapeXml(image.left)}</text>`,
		`<text x="${leftWidth + rightWidth / 2}" y="18">${escapeXml(image.right)}</text>`,
		`</g>`,
		`</svg>`,
	].join("");
}

/** A date as the badge prints it: 29 Oct 2026, in UTC. */
export function badgeDate(date: Date): string {
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	return `${date.getUTCDate()} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}
