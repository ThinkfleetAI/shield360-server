import { ConnectorHttpError, connectorJson, tokenRoles, type HttpDeps } from "./http";
import { QUARANTINE_NAME, TAG_NAME } from "./types";
import type { RawMessage } from "./parse";

// SHIELD: email connectors — Microsoft 365 through Microsoft Graph, with an
// app-only token (client credentials) for the organization's tenant.
//
// Two ways in. Shield360's own multi-tenant apps: an administrator grants
// admin consent (adminConsentUrl) — the read app holds Mail.Read and
// User.ReadBasic.All, the protect app Mail.ReadWrite and User.ReadBasic.All,
// and the protect app is consented only when the organization picks a mode
// that changes mail. Or the organization's own app registration (self-hosted,
// or a customer who prefers it), whose secret is kept encrypted.
//
// New mail: a change notification subscription per mailbox on its inbox
// (created messages, no resource data), validated by Graph on creation and
// renewed before it expires; a delta query on the inbox is the bounded
// fallback. Ids are immutable (Prefer: IdType="ImmutableId"), so a message
// keeps its id when it moves to quarantine and back.

export type MicrosoftApp = { clientId: string; clientSecret: string };
export type MicrosoftCtx = { tenantId: string; app: MicrosoftApp; deps?: HttpDeps; authority?: string; graph?: string };

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isTenantId = (v: unknown): v is string => typeof v === "string" && GUID.test(v);
const ID = /^[A-Za-z0-9=_+/-]{1,512}$/;
export const isGraphId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

/** Subscriptions are asked for this long (Outlook messages allow up to 10,080 minutes). */
export const SUBSCRIPTION_MINUTES = 4_320;
/** A subscription with less than this left is renewed. */
export const RENEW_BEFORE_MS = 36 * 3600 * 1000;

const authority = (c: MicrosoftCtx) => (c.authority || "https://login.microsoftonline.com").replace(/\/+$/, "");
const graph = (c: MicrosoftCtx) => (c.graph || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
const IMMUTABLE = 'IdType="ImmutableId"';

/** Where an administrator grants consent to one of Shield360's apps. */
export function adminConsentUrl(clientId: string, redirectUri: string, state: string, base = "https://login.microsoftonline.com"): string {
	const p = new URLSearchParams({ client_id: clientId, scope: "https://graph.microsoft.com/.default", redirect_uri: redirectUri, state });
	return `${base.replace(/\/+$/, "")}/organizations/v2.0/adminconsent?${p.toString()}`;
}

const tokens = new Map<string, { token: string; until: number }>();

/** An app-only Graph token for the tenant, cached until five minutes before it expires. */
export async function graphToken(c: MicrosoftCtx, now = Date.now()): Promise<string> {
	if (!isTenantId(c.tenantId)) throw new ConnectorHttpError("That is not a directory (tenant) id.", 400, "not_configured");
	if (!c.app.clientId || !c.app.clientSecret) throw new ConnectorHttpError("The Microsoft app is not configured.", 400, "not_configured");
	const key = `${c.tenantId}|${c.app.clientId}`;
	const hit = tokens.get(key);
	if (hit && hit.until > now) return hit.token;
	const res = await connectorJson<{ access_token?: string; expires_in?: number }>(
		`${authority(c)}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.app.clientId, client_secret: c.app.clientSecret, scope: "https://graph.microsoft.com/.default" }).toString(),
		},
		c.deps,
		"Microsoft sign-in"
	);
	if (!res?.access_token) throw new ConnectorHttpError("Microsoft returned no access token.", 502, "consent_revoked");
	tokens.set(key, { token: res.access_token, until: now + (Math.max(300, Number(res.expires_in) || 3600) - 300) * 1000 });
	return res.access_token;
}

/** What the tenant granted: read, and whether write too. Consent revoked → throws with health "consent_revoked". */
export async function grantedAccess(c: MicrosoftCtx): Promise<{ read: boolean; write: boolean; roles: string[] }> {
	const roles = tokenRoles(await graphToken(c));
	const write = roles.includes("Mail.ReadWrite");
	return { read: write || roles.includes("Mail.Read"), write, roles };
}

async function call<T>(c: MicrosoftCtx, path: string, init: RequestInit = {}, what = "Microsoft Graph"): Promise<T> {
	const token = await graphToken(c);
	const url = path.startsWith("https://") ? path : `${graph(c)}${path}`;
	if (!url.startsWith(`${graph(c)}/`)) throw new ConnectorHttpError("Unexpected Graph address.", 400, null);
	return connectorJson<T>(url, { ...init, headers: { Authorization: `Bearer ${token}`, Prefer: IMMUTABLE, ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) } }, c.deps, what);
}

export type DirectoryUser = { id: string; address: string };

/** The tenant's users with a mail address, up to `max`. */
export async function listMailboxes(c: MicrosoftCtx, max: number): Promise<DirectoryUser[]> {
	const out: DirectoryUser[] = [];
	let next: string | undefined = "/users?$select=id,mail,userPrincipalName&$top=999";
	while (next && out.length < max) {
		const page: { value?: { id?: string; mail?: string | null }[]; "@odata.nextLink"?: string } = await call(c, next, {}, "Listing mailboxes");
		for (const u of page?.value ?? []) if (u.id && isGraphId(u.id) && typeof u.mail === "string" && u.mail.includes("@")) out.push({ id: u.id, address: u.mail.toLowerCase() });
		next = page?.["@odata.nextLink"];
	}
	return out.slice(0, max);
}

export type Subscription = { id: string; expiresAt: Date };

export async function createSubscription(c: MicrosoftCtx, userId: string, notificationUrl: string, clientState: string, now = new Date()): Promise<Subscription> {
	const expirationDateTime = new Date(now.getTime() + SUBSCRIPTION_MINUTES * 60_000).toISOString();
	const res = await call<{ id?: string; expirationDateTime?: string }>(
		c,
		"/subscriptions",
		{
			method: "POST",
			body: JSON.stringify({
				changeType: "created",
				notificationUrl,
				lifecycleNotificationUrl: notificationUrl,
				resource: `users/${encodeURIComponent(userId)}/mailFolders('inbox')/messages`,
				expirationDateTime,
				clientState,
			}),
		},
		"Creating a mail subscription"
	);
	if (!res?.id) throw new ConnectorHttpError("Microsoft returned no subscription.", 502, "subscription_failed");
	return { id: res.id, expiresAt: new Date(res.expirationDateTime || expirationDateTime) };
}

export async function renewSubscription(c: MicrosoftCtx, subscriptionId: string, now = new Date()): Promise<Subscription> {
	const expirationDateTime = new Date(now.getTime() + SUBSCRIPTION_MINUTES * 60_000).toISOString();
	const res = await call<{ id?: string; expirationDateTime?: string }>(c, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "PATCH", body: JSON.stringify({ expirationDateTime }) }, "Renewing a mail subscription");
	return { id: res?.id || subscriptionId, expiresAt: new Date(res?.expirationDateTime || expirationDateTime) };
}

export async function deleteSubscription(c: MicrosoftCtx, subscriptionId: string): Promise<void> {
	await call(c, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "DELETE" }, "Removing a mail subscription").catch((e) => {
		if (e instanceof ConnectorHttpError && e.status === 404) return;
		throw e;
	});
}

/**
 * The fallback: new inbox messages since `cursor` (a deltaLink or nextLink),
 * at most `pages` pages. Without a cursor it starts from now, so the first
 * read never judges old mail. Returns the ids and where to continue.
 */
export async function inboxDelta(c: MicrosoftCtx, userId: string, cursor: string | null, pages: number, now = new Date()): Promise<{ ids: string[]; cursor: string | null }> {
	const start = `/users/${encodeURIComponent(userId)}/mailFolders/inbox/messages/delta?$select=id&$filter=receivedDateTime+ge+${encodeURIComponent(now.toISOString())}`;
	let next: string | null = cursor && cursor.startsWith(`${graph(c)}/`) ? cursor : start;
	const seeding = !cursor;
	const ids: string[] = [];
	let last: string | null = cursor;
	for (let i = 0; i < pages && next; i++) {
		const page: { value?: { id?: string; "@removed"?: unknown }[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string } = await call(c, next, { headers: { Prefer: `${IMMUTABLE}, odata.maxpagesize=50` } }, "Reading new mail");
		if (!seeding) for (const m of page?.value ?? []) if (m.id && !m["@removed"] && isGraphId(m.id)) ids.push(m.id);
		if (page?.["@odata.deltaLink"]) {
			last = page["@odata.deltaLink"];
			next = null;
		} else {
			next = page?.["@odata.nextLink"] ?? null;
			last = next ?? last;
		}
	}
	return { ids, cursor: last };
}

type GraphMessage = {
	id?: string;
	internetMessageId?: string;
	subject?: string;
	from?: { emailAddress?: { name?: string; address?: string } };
	replyTo?: { emailAddress?: { address?: string } }[];
	body?: { contentType?: string; content?: string };
	internetMessageHeaders?: { name?: string; value?: string }[];
	hasAttachments?: boolean;
	meetingMessageType?: string | null;
	categories?: string[];
	"@odata.type"?: string;
};

/** One message as the analysis needs it: headers, the HTML body (masked later, in memory), attachments' names, types and sizes. */
export async function readMessage(c: MicrosoftCtx, userId: string, messageId: string): Promise<RawMessage | null> {
	const base = `/users/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}`;
	let m: GraphMessage;
	try {
		m = await call<GraphMessage>(c, `${base}?$select=id,internetMessageId,subject,from,replyTo,body,internetMessageHeaders,hasAttachments,meetingMessageType,categories`, { headers: { Prefer: `${IMMUTABLE}, outlook.body-content-type="html"` } }, "Reading a message");
	} catch (e) {
		if (e instanceof ConnectorHttpError && e.status === 404) return null;
		throw e;
	}
	const attachments = m.hasAttachments
		? ((await call<{ value?: { name?: string; contentType?: string; size?: number; isInline?: boolean }[] }>(c, `${base}/attachments?$select=name,contentType,size,isInline`, {}, "Reading attachment names").catch(() => ({ value: [] })))?.value ?? [])
		: [];
	return {
		id: m.id || messageId,
		internetMessageId: m.internetMessageId,
		from: { name: m.from?.emailAddress?.name ?? "", address: m.from?.emailAddress?.address ?? "" },
		replyTo: (m.replyTo ?? []).map((r) => r.emailAddress?.address ?? "").filter(Boolean),
		headers: (m.internetMessageHeaders ?? []).filter((h) => h.name && typeof h.value === "string").map((h) => ({ name: h.name!, value: h.value! })),
		subject: m.subject ?? "",
		html: m.body?.contentType === "html" ? m.body.content ?? "" : "",
		text: m.body?.contentType === "text" ? m.body.content ?? "" : "",
		attachments: attachments.map((a) => ({ name: a.name ?? "", contentType: a.contentType, size: a.size, inline: a.isInline })),
		isCalendarInvite: !!m.meetingMessageType && m.meetingMessageType !== "none",
		labels: m.categories ?? [],
	};
}

/** The connector's quarantine folder in this mailbox, made when missing. */
export async function ensureQuarantineFolder(c: MicrosoftCtx, userId: string): Promise<string> {
	const filter = encodeURIComponent(`displayName eq '${QUARANTINE_NAME}'`);
	const found = await call<{ value?: { id?: string }[] }>(c, `/users/${encodeURIComponent(userId)}/mailFolders?$filter=${filter}&$select=id`, {}, "Finding the quarantine folder");
	const id = found?.value?.[0]?.id;
	if (id) return id;
	const made = await call<{ id?: string }>(c, `/users/${encodeURIComponent(userId)}/mailFolders`, { method: "POST", body: JSON.stringify({ displayName: QUARANTINE_NAME, isHidden: false }) }, "Making the quarantine folder");
	if (!made?.id) throw new ConnectorHttpError("Microsoft made no quarantine folder.", 502, null);
	return made.id;
}

/** Moves a message; "inbox" is the well-known name for releasing. */
export async function moveMessage(c: MicrosoftCtx, userId: string, messageId: string, destinationId: string): Promise<string> {
	const res = await call<{ id?: string }>(c, `/users/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}/move`, { method: "POST", body: JSON.stringify({ destinationId }) }, "Moving a message");
	return res?.id || messageId;
}

/** Adds or removes the connector's category, keeping the message's others. */
export async function setTag(c: MicrosoftCtx, userId: string, messageId: string, on: boolean): Promise<void> {
	const base = `/users/${encodeURIComponent(userId)}/messages/${encodeURIComponent(messageId)}`;
	const m = await call<{ categories?: string[] }>(c, `${base}?$select=categories`, {}, "Reading a message's categories");
	const current = (m?.categories ?? []).filter((x) => x !== TAG_NAME);
	await call(c, base, { method: "PATCH", body: JSON.stringify({ categories: on ? [...current, TAG_NAME] : current }) }, "Tagging a message");
}

/** For tests. */
export function clearGraphTokens() {
	tokens.clear();
}

/** Graph's validation request: the token to echo, when it is one. */
export function validationTokenOf(url: URL): string | null {
	const token = url.searchParams.get("validationToken");
	if (token === null) return null;
	return token.length > 0 && token.length <= 4096 ? token : "";
}

