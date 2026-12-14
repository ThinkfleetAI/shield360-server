import getMessage from "@/constants/messages";
import { escapeHtml } from "@/lib/mail/invitations";
import { verifyUnsubscribeToken } from "@/lib/platform/assessment/email";
import { unsubscribeAssessmentLead } from "@/lib/platform/assessment/leads";

export const dynamic = "force-dynamic";

// GET  /api/assessment/unsubscribe?id=…&t=… — a page with one button.
// POST /api/assessment/unsubscribe            — the button: stops reminders and
//                                               withdraws consent to follow up.
//
// SHIELD: linked from assessment emails. The token is an HMAC over the lead id,
// so a link works only for the row it was made for. GET changes nothing: mail
// scanners open links, and an unsubscribe must be something the person did.

const ID = /^[a-z0-9]{20,40}$/;

function page(title: string, body: string, status = 200) {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;color:#111;background:#fff}button{font:inherit;padding:.6rem 1.2rem;border-radius:6px;border:1px solid #111;background:#111;color:#fff;cursor:pointer}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`;
	return new Response(html, {
		status,
		headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" },
	});
}

function credentials(params: URLSearchParams) {
	const id = params.get("id") || "";
	const token = params.get("t") || "";
	return ID.test(id) && verifyUnsubscribeToken(id, token) ? { id, token } : null;
}

export async function GET(request: Request) {
	const m = getMessage();
	const found = credentials(new URL(request.url).searchParams);
	if (!found) return page(m.ASSESSMENT_UNSUBSCRIBE_INVALID_TITLE, `<p>${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_INVALID)}</p>`, 400);
	return page(
		m.ASSESSMENT_UNSUBSCRIBE_TITLE,
		`<p>${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_EXPLAIN)}</p><form method="post"><input type="hidden" name="id" value="${escapeHtml(found.id)}"><input type="hidden" name="t" value="${escapeHtml(found.token)}"><button type="submit">${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_BUTTON)}</button></form>`
	);
}

export async function POST(request: Request) {
	const m = getMessage();
	let params: URLSearchParams;
	try {
		params = new URLSearchParams(await request.text());
	} catch {
		return page(m.ASSESSMENT_UNSUBSCRIBE_INVALID_TITLE, `<p>${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_INVALID)}</p>`, 400);
	}
	const found = credentials(params);
	if (!found) return page(m.ASSESSMENT_UNSUBSCRIBE_INVALID_TITLE, `<p>${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_INVALID)}</p>`, 400);
	await unsubscribeAssessmentLead(found.id);
	return page(m.ASSESSMENT_UNSUBSCRIBE_DONE_TITLE, `<p>${escapeHtml(m.ASSESSMENT_UNSUBSCRIBE_DONE)}</p>`);
}
