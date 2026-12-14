import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { consoleLog } from "@/utils/log";
import { consumeLink, findUsableLink, linkKey, verifyToken, type LinkPayload } from "@/lib/incidents/links";
import { transition, type IncidentActor } from "@/lib/incidents/engine";

export const dynamic = "force-dynamic";

// SHIELD: incidents — the acknowledge and resolve links in notifications.
//
// GET  /api/alerting/incident-action?token=… — a confirmation page with one
//      button. Opening the link changes nothing, so mail scanners and link
//      previews that fetch every URL acknowledge nothing.
// POST /api/alerting/incident-action — token=… (form or JSON): does it.
//
// No session: the token is the authority. It is HMAC-signed with a key only
// this deployment has (checked in constant time before the database is
// read), expires, and works once (lib/incidents/links.ts). The incident it
// names, the action and who it was sent to come from the signed token and
// its stored row, never from anything else in the request. Every change is
// on the incident's timeline and in the audit log, as the recipient.

const PER_MINUTE = 30;
const MAX_BODY_BYTES = 4096;

const htmlEscape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function page(status: number, title: string, body: string): Response {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${htmlEscape(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#fafaf9;color:#1c1917;margin:0;padding:48px 16px}main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:24px}h1{font-size:18px;margin:0 0 12px}p{font-size:14px;line-height:1.5;margin:0 0 16px}button{font:inherit;font-weight:600;background:#1c1917;color:#fff;border:0;border-radius:8px;padding:10px 16px;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#0c0a09;color:#f5f5f4}main{background:#1c1917;border-color:#292524}button{background:#f5f5f4;color:#1c1917}}</style></head><body><main><h1>${htmlEscape(title)}</h1>${body}</main></body></html>`;
	return new Response(html, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"Referrer-Policy": "no-referrer",
			"X-Frame-Options": "DENY",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
		},
	});
}

// SHIELD: security — only the address the trusted proxy appended. The leftmost
// X-Forwarded-For entry and X-Real-IP are the client's own words, and gave a
// fresh allowance for every request (lib/ratelimit/client-ip.ts).
function clientKey(request: Request): string {
	return clientAddress(request.headers) ?? "unknown";
}

async function limited(request: Request): Promise<boolean> {
	const limit = await getLimiter().consume(`incident-action:${clientKey(request)}`, PER_MINUTE, 60_000);
	return !limit.allowed;
}

function refused(reason: "malformed" | "signature" | "expired" | "used" | "unavailable"): Response {
	const m = getMessage();
	const text = reason === "expired" || reason === "used" ? m.INCIDENT_LINK_USED_OR_EXPIRED : reason === "unavailable" ? m.INCIDENT_LINK_UNAVAILABLE : m.INCIDENT_LINK_INVALID;
	return page(reason === "unavailable" ? 404 : 400, m.INCIDENT_LINK_TITLE, `<p>${htmlEscape(text)}</p>`);
}

function verified(token: unknown): [Response | null, LinkPayload | null] {
	const key = linkKey();
	if (!key) return [refused("unavailable"), null];
	const [failure, payload] = verifyToken(token, key);
	if (failure || !payload) return [refused(failure === "expired" ? "expired" : failure === "signature" ? "signature" : "malformed"), null];
	return [null, payload];
}

export async function GET(request: Request) {
	const m = getMessage();
	if (await limited(request)) return page(429, m.INCIDENT_LINK_TITLE, `<p>${htmlEscape(m.INCIDENT_LINK_RATE_LIMITED)}</p>`);
	const token = new URL(request.url).searchParams.get("token");
	const [bad, payload] = verified(token);
	if (bad || !payload) return bad!;
	const row = await findUsableLink(payload);
	if (!row) return refused("used");
	const incident = await prisma.incident.findFirst({ where: { id: payload.incidentId, organisationId: row.organisationId }, select: { title: true, status: true } });
	if (!incident) return refused("used");
	const verb = payload.action === "acknowledge" ? m.INCIDENT_NOTIFY_ACKNOWLEDGE : m.INCIDENT_NOTIFY_RESOLVE;
	return page(
		200,
		m.INCIDENT_LINK_CONFIRM_TITLE(verb),
		`<p>${htmlEscape(incident.title)}</p><p>${htmlEscape(m.INCIDENT_LINK_STATUS(incident.status))}</p><form method="post" action="/api/alerting/incident-action"><input type="hidden" name="token" value="${htmlEscape(token || "")}"><button type="submit">${htmlEscape(verb)}</button></form>`
	);
}

async function tokenFromBody(request: Request): Promise<unknown> {
	const text = await request.text();
	if (text.length > MAX_BODY_BYTES) return null;
	const type = (request.headers.get("content-type") || "").toLowerCase();
	if (type.includes("json")) {
		try {
			const body = JSON.parse(text) as Record<string, unknown>;
			return body && typeof body === "object" ? body.token : null;
		} catch {
			return null;
		}
	}
	return new URLSearchParams(text).get("token");
}

export async function POST(request: Request) {
	const m = getMessage();
	if (await limited(request)) return page(429, m.INCIDENT_LINK_TITLE, `<p>${htmlEscape(m.INCIDENT_LINK_RATE_LIMITED)}</p>`);
	const [bad, payload] = verified(await tokenFromBody(request));
	if (bad || !payload) return bad!;
	try {
		const link = await consumeLink(payload);
		if (!link) return refused("used");
		const incident = await prisma.incident.findFirst({ where: { id: link.incidentId, organisationId: link.organisationId } });
		if (!incident) return refused("used");
		let actor: IncidentActor = { type: "link" };
		if (link.recipientType === "user") {
			const member = await prisma.organisationUser.findFirst({
				where: { organisationId: link.organisationId, userId: link.recipientId },
				select: { userId: true, user: { select: { email: true } } },
			});
			// Someone who has left the organisation cannot act through an old link.
			if (!member) return refused("used");
			actor = { type: "link", userId: member.userId, email: member.user.email };
		}
		const done = await transition(incident, link.action, actor);
		const verb = link.action === "acknowledge" ? m.INCIDENT_LINK_DONE_ACKNOWLEDGED : m.INCIDENT_LINK_DONE_RESOLVED;
		return page(200, done ? verb : m.INCIDENT_LINK_ALREADY, `<p>${htmlEscape(incident.title)}</p>`);
	} catch (err) {
		consoleLog(`Incident link failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return page(500, m.INCIDENT_LINK_TITLE, `<p>${htmlEscape(m.INCIDENT_LINK_FAILED)}</p>`);
	}
}
