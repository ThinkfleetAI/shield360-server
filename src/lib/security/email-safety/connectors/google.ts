import { createSign } from "crypto";
import { ConnectorHttpError, connectorJson, type HttpDeps } from "./http";
import { parseAddress, type RawMessage } from "./parse";
import { QUARANTINE_NAME, TAG_NAME } from "./types";

// SHIELD: email connectors — Google Workspace through the Gmail API, with a
// service account acting as each user through domain-wide delegation. The
// Workspace administrator authorizes the service account's client id for
// exactly gmail.readonly and admin.directory.user.readonly (monitor), or
// gmail.modify and admin.directory.user.readonly (tag or quarantine), in the
// Admin console. The directory is read as the administrator the organization
// named, to find the mailboxes.
//
// New mail: users.watch on each inbox publishes to a Pub/Sub topic whose push
// subscription calls Shield360 with an OIDC token (verified in pubsub-auth.ts);
// the watch is renewed before its seven days run out. History since the last
// historyId is the bounded fallback, and what a notification triggers.

export type ServiceAccountKey = { client_email: string; private_key: string; client_id?: string; token_uri?: string };
export type GoogleCtx = { account: ServiceAccountKey; deps?: HttpDeps; gmail?: string; directory?: string };

const TOKEN_URI = "https://oauth2.googleapis.com/token";
const gmail = (c: GoogleCtx) => (c.gmail || "https://gmail.googleapis.com/gmail/v1").replace(/\/+$/, "");
const directory = (c: GoogleCtx) => (c.directory || "https://admin.googleapis.com/admin/directory/v1").replace(/\/+$/, "");

/** A watch with less than this left is renewed (watches last seven days). */
export const WATCH_RENEW_BEFORE_MS = 2 * 86_400_000;

export function parseServiceAccountKey(json: string | undefined | null): ServiceAccountKey | null {
	if (!json) return null;
	try {
		const k = JSON.parse(json) as Partial<ServiceAccountKey>;
		if (typeof k.client_email !== "string" || typeof k.private_key !== "string" || !k.private_key.includes("PRIVATE KEY")) return null;
		return { client_email: k.client_email, private_key: k.private_key, ...(typeof k.client_id === "string" ? { client_id: k.client_id } : {}), ...(typeof k.token_uri === "string" ? { token_uri: k.token_uri } : {}) };
	} catch {
		return null;
	}
}

const tokens = new Map<string, { token: string; until: number }>();
const b64url = (s: string) => Buffer.from(s).toString("base64url");

/** A token acting as `subject` for `scopes`. Delegation not authorized → throws with health "delegation_missing". */
export async function googleToken(c: GoogleCtx, scopes: readonly string[], subject: string, now = Date.now()): Promise<string> {
	const key = `${c.account.client_email}|${subject}|${scopes.join(" ")}`;
	const hit = tokens.get(key);
	if (hit && hit.until > now) return hit.token;
	const tokenUri = c.account.token_uri && /^https:\/\/oauth2\.googleapis\.com\//.test(c.account.token_uri) ? c.account.token_uri : TOKEN_URI;
	const iat = Math.floor(now / 1000);
	const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iss: c.account.client_email, scope: scopes.join(" "), aud: tokenUri, iat, exp: iat + 3600, sub: subject }))}`;
	let signature: string;
	try {
		signature = createSign("RSA-SHA256").update(unsigned).sign(c.account.private_key, "base64url");
	} catch {
		throw new ConnectorHttpError("The service account's key could not sign.", 400, "not_configured");
	}
	let res: { access_token?: string; expires_in?: number };
	try {
		res = await connectorJson(tokenUri, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }).toString() }, c.deps, "Google sign-in");
	} catch (e) {
		// unauthorized_client: the scopes are not authorized for this client id in the Admin console.
		if (e instanceof ConnectorHttpError && (e.status === 400 || e.status === 401 || e.status === 403)) throw new ConnectorHttpError(e.message, e.status, "delegation_missing", e.code);
		throw e;
	}
	if (!res?.access_token) throw new ConnectorHttpError("Google returned no access token.", 502, "delegation_missing");
	tokens.set(key, { token: res.access_token, until: now + (Math.max(300, Number(res.expires_in) || 3600) - 300) * 1000 });
	return res.access_token;
}

async function call<T>(c: GoogleCtx, token: string, url: string, init: RequestInit = {}, what = "Gmail"): Promise<T> {
	if (!url.startsWith(`${gmail(c)}/`) && !url.startsWith(`${directory(c)}/`)) throw new ConnectorHttpError("Unexpected Google address.", 400, null);
	return connectorJson<T>(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) } }, c.deps, what);
}

const u = (address: string) => encodeURIComponent(address);

export type GoogleUser = { id: string; address: string };

/** The domain's active users, read as the administrator, up to `max`. */
export async function listGoogleMailboxes(c: GoogleCtx, adminSubject: string, scopes: readonly string[], max: number): Promise<GoogleUser[]> {
	const token = await googleToken(c, scopes, adminSubject);
	const out: GoogleUser[] = [];
	let pageToken: string | undefined;
	do {
		const qs = new URLSearchParams({ customer: "my_customer", maxResults: "500", projection: "basic", fields: "users(id,primaryEmail,suspended,archived),nextPageToken", ...(pageToken ? { pageToken } : {}) });
		const page = await call<{ users?: { id?: string; primaryEmail?: string; suspended?: boolean; archived?: boolean }[]; nextPageToken?: string }>(c, token, `${directory(c)}/users?${qs.toString()}`, {}, "Listing mailboxes");
		for (const x of page?.users ?? []) if (x.id && x.primaryEmail && !x.suspended && !x.archived) out.push({ id: x.id, address: x.primaryEmail.toLowerCase() });
		pageToken = page?.nextPageToken;
	} while (pageToken && out.length < max);
	return out.slice(0, max);
}

export async function watchInbox(c: GoogleCtx, token: string, address: string, topicName: string): Promise<{ historyId: string; expiresAt: Date }> {
	const res = await call<{ historyId?: string; expiration?: string }>(c, token, `${gmail(c)}/users/${u(address)}/watch`, { method: "POST", body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "INCLUDE" }) }, "Watching an inbox");
	if (!res?.historyId) throw new ConnectorHttpError("Google returned no history id.", 502, "subscription_failed");
	return { historyId: String(res.historyId), expiresAt: new Date(Number(res.expiration) || Date.now() + 7 * 86_400_000) };
}

export async function stopWatch(c: GoogleCtx, token: string, address: string): Promise<void> {
	await call(c, token, `${gmail(c)}/users/${u(address)}/stop`, { method: "POST" }, "Stopping a watch").catch(() => undefined);
}

/**
 * Inbox messages added since `startHistoryId`, at most `pages` pages. When the
 * history id is too old (404), starts again from the mailbox's current one,
 * judging nothing in between (the gap is reported, not guessed at).
 */
export async function historySince(c: GoogleCtx, token: string, address: string, startHistoryId: string | null, pages: number): Promise<{ ids: string[]; historyId: string | null; reset: boolean }> {
	if (!startHistoryId) {
		const profile = await call<{ historyId?: string }>(c, token, `${gmail(c)}/users/${u(address)}/profile`, {}, "Reading a mailbox");
		return { ids: [], historyId: profile?.historyId ? String(profile.historyId) : null, reset: false };
	}
	const ids: string[] = [];
	let pageToken: string | undefined;
	let latest: string | null = startHistoryId;
	for (let i = 0; i < pages; i++) {
		const qs = new URLSearchParams({ startHistoryId, historyTypes: "messageAdded", labelId: "INBOX", maxResults: "100", ...(pageToken ? { pageToken } : {}) });
		let page: { history?: { messagesAdded?: { message?: { id?: string } }[] }[]; historyId?: string; nextPageToken?: string };
		try {
			page = await call(c, token, `${gmail(c)}/users/${u(address)}/history?${qs.toString()}`, {}, "Reading new mail");
		} catch (e) {
			if (e instanceof ConnectorHttpError && e.status === 404) {
				const fresh = await historySince(c, token, address, null, 0);
				return { ids: [], historyId: fresh.historyId, reset: true };
			}
			throw e;
		}
		for (const h of page?.history ?? []) for (const a of h.messagesAdded ?? []) if (a.message?.id && /^[A-Za-z0-9_-]{1,128}$/.test(a.message.id)) ids.push(a.message.id);
		if (page?.historyId) latest = String(page.historyId);
		pageToken = page?.nextPageToken;
		if (!pageToken) break;
	}
	return { ids: Array.from(new Set(ids)), historyId: latest, reset: false };
}

type Part = { mimeType?: string; filename?: string; headers?: { name?: string; value?: string }[]; body?: { size?: number; data?: string; attachmentId?: string }; parts?: Part[] };

const decode = (data: string | undefined) => (data ? Buffer.from(data, "base64url").toString("utf8") : "");

/** Walks the MIME tree: the first HTML and text bodies, and every attachment's name, type and size (never its content). */
export function walkParts(root: Part | undefined): { html: string; text: string; attachments: RawMessage["attachments"]; calendar: boolean } {
	const out = { html: "", text: "", attachments: [] as RawMessage["attachments"], calendar: false };
	const stack: { part: Part; depth: number }[] = root ? [{ part: root, depth: 0 }] : [];
	let visited = 0;
	while (stack.length && visited++ < 500) {
		const { part, depth } = stack.pop()!;
		const type = (part.mimeType ?? "").toLowerCase();
		const disposition = (part.headers ?? []).find((h) => h.name?.toLowerCase() === "content-disposition")?.value ?? "";
		if (type === "text/calendar") out.calendar = true;
		if (part.filename) {
			out.attachments.push({ name: part.filename, contentType: part.mimeType, size: part.body?.size, inline: /^inline/i.test(disposition) });
		} else if (type === "text/html" && !out.html) out.html = decode(part.body?.data);
		else if (type === "text/plain" && !out.text) out.text = decode(part.body?.data);
		if (depth < 20) for (const p of [...(part.parts ?? [])].reverse()) stack.push({ part: p, depth: depth + 1 });
	}
	return out;
}

export async function readGmailMessage(c: GoogleCtx, token: string, address: string, messageId: string): Promise<RawMessage | null> {
	let m: { id?: string; labelIds?: string[]; payload?: Part };
	try {
		m = await call(c, token, `${gmail(c)}/users/${u(address)}/messages/${encodeURIComponent(messageId)}?format=full`, {}, "Reading a message");
	} catch (e) {
		if (e instanceof ConnectorHttpError && e.status === 404) return null;
		throw e;
	}
	const headers = (m.payload?.headers ?? []).filter((h) => h.name && typeof h.value === "string").map((h) => ({ name: h.name!, value: h.value! }));
	const header = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value;
	const walked = walkParts(m.payload);
	return {
		id: m.id || messageId,
		internetMessageId: header("message-id"),
		from: parseAddress(header("from") ?? ""),
		replyTo: (header("reply-to") ?? "")
			.split(",")
			.map((r) => parseAddress(r).address)
			.filter((a) => a.includes("@")),
		headers,
		subject: header("subject") ?? "",
		html: walked.html,
		text: walked.text,
		attachments: walked.attachments,
		isCalendarInvite: walked.calendar,
		labels: m.labelIds ?? [],
	};
}

/** The id of a label with this name in the mailbox, made when missing. */
export async function ensureLabel(c: GoogleCtx, token: string, address: string, name: string): Promise<string> {
	const list = await call<{ labels?: { id?: string; name?: string }[] }>(c, token, `${gmail(c)}/users/${u(address)}/labels`, {}, "Reading labels");
	const found = list?.labels?.find((l) => l.name === name)?.id;
	if (found) return found;
	const made = await call<{ id?: string }>(c, token, `${gmail(c)}/users/${u(address)}/labels`, { method: "POST", body: JSON.stringify({ name, labelListVisibility: "labelShow", messageListVisibility: "show" }) }, "Making a label");
	if (!made?.id) throw new ConnectorHttpError("Google made no label.", 502, null);
	return made.id;
}

export async function modifyLabels(c: GoogleCtx, token: string, address: string, messageId: string, add: string[], remove: string[]): Promise<void> {
	await call(c, token, `${gmail(c)}/users/${u(address)}/messages/${encodeURIComponent(messageId)}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) }, "Labelling a message");
}

export const ensureQuarantineLabel = (c: GoogleCtx, token: string, address: string) => ensureLabel(c, token, address, QUARANTINE_NAME);
export const ensureTagLabel = (c: GoogleCtx, token: string, address: string) => ensureLabel(c, token, address, TAG_NAME.replace(":", ""));

/** For tests. */
export function clearGoogleTokens() {
	tokens.clear();
}
