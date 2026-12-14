import { googleSharedAccount, googleTopic, microsoftNotificationUrl, microsoftSharedApp } from "./config";
import * as g from "./google";
import { ConnectorHttpError, type HttpDeps } from "./http";
import * as ms from "./microsoft";
import type { RawMessage } from "./parse";
import { open, type ConnectorRow, type GoogleCredentials, type MicrosoftCredentials } from "./store";
import { GOOGLE_SCOPES } from "./types";

// SHIELD: email connectors — one interface over Microsoft Graph and the Gmail
// API, so the sync, the processing and the actions never branch on the
// provider. Built per connector from its sealed credentials; nothing is cached
// here beyond the provider clients' own short-lived tokens.

export type MailboxRef = { id: string; providerUserId: string; sealedAddress: string | null; subscriptionId: string | null; subscriptionExpiresAt: Date | null; cursor: string | null; quarantineRef: string | null; tagRef: string | null };
export type Watch = { subscriptionId: string; expiresAt: Date; cursor?: string | null };

export interface MailProvider {
	readonly provider: "microsoft" | "google";
	/** What the consent or delegation grants now. Throws a ConnectorHttpError with a health code when nothing is granted. */
	access(): Promise<{ read: boolean; write: boolean }>;
	listMailboxes(max: number): Promise<{ id: string; address: string }[]>;
	watch(mb: MailboxRef): Promise<Watch>;
	renew(mb: MailboxRef): Promise<Watch>;
	unwatch(mb: MailboxRef): Promise<void>;
	/** New message ids since the mailbox's cursor (bounded), and the next cursor. */
	newMessages(mb: MailboxRef, pages: number, hint?: string): Promise<{ ids: string[]; cursor: string | null; reset?: boolean }>;
	read(mb: MailboxRef, messageId: string): Promise<RawMessage | null>;
	/** Moves to quarantine; returns the folder or label used. */
	quarantine(mb: MailboxRef, messageId: string): Promise<{ quarantineRef: string }>;
	release(mb: MailboxRef, messageId: string): Promise<void>;
	tag(mb: MailboxRef, messageId: string, on: boolean): Promise<{ tagRef?: string }>;
	/** Whether a subscription needs renewing now. */
	dueForRenewal(mb: MailboxRef, now: Date): boolean;
}

export class NotConfiguredError extends ConnectorHttpError {
	constructor(message: string) {
		super(message, 400, "not_configured");
	}
}

function microsoft(row: ConnectorRow, deps?: HttpDeps): MailProvider {
	const creds = open<MicrosoftCredentials>(row.sealedCredentials) ?? { kind: "shared" };
	const app = creds.kind === "own" ? { clientId: creds.clientId, clientSecret: creds.clientSecret } : microsoftSharedApp(row.writeAccess ? "write" : "read");
	if (!app) throw new NotConfiguredError("Shield360's Microsoft app is not set up on this deployment.");
	if (!row.tenantRef) throw new NotConfiguredError("The connector has no tenant.");
	const ctx: ms.MicrosoftCtx = { tenantId: row.tenantRef, app, deps };
	const secret = () => open<string>(row.sealedWebhookSecret) ?? "";
	return {
		provider: "microsoft",
		access: () => ms.grantedAccess(ctx),
		listMailboxes: (max) => ms.listMailboxes(ctx, max),
		async watch(mb) {
			const url = microsoftNotificationUrl();
			if (!url.startsWith("https://")) throw new NotConfiguredError("Microsoft notifications need the deployment's public HTTPS address (NEXTAUTH_URL).");
			const s = await ms.createSubscription(ctx, mb.providerUserId, url, secret());
			return { subscriptionId: s.id, expiresAt: s.expiresAt };
		},
		async renew(mb) {
			if (!mb.subscriptionId) return this.watch(mb);
			try {
				const s = await ms.renewSubscription(ctx, mb.subscriptionId);
				return { subscriptionId: s.id, expiresAt: s.expiresAt };
			} catch (e) {
				// Gone (expired or removed by Microsoft): make a new one.
				if (e instanceof ConnectorHttpError && e.status === 404) return this.watch({ ...mb, subscriptionId: null });
				throw e;
			}
		},
		unwatch: async (mb) => {
			if (mb.subscriptionId) await ms.deleteSubscription(ctx, mb.subscriptionId);
		},
		newMessages: (mb, pages) => ms.inboxDelta(ctx, mb.providerUserId, mb.cursor, pages),
		read: (mb, id) => ms.readMessage(ctx, mb.providerUserId, id),
		async quarantine(mb, id) {
			const folder = mb.quarantineRef || (await ms.ensureQuarantineFolder(ctx, mb.providerUserId));
			try {
				await ms.moveMessage(ctx, mb.providerUserId, id, folder);
			} catch (e) {
				// The folder was deleted by the person: make it again once.
				if (!(e instanceof ConnectorHttpError) || e.status !== 404 || !mb.quarantineRef) throw e;
				const fresh = await ms.ensureQuarantineFolder(ctx, mb.providerUserId);
				await ms.moveMessage(ctx, mb.providerUserId, id, fresh);
				return { quarantineRef: fresh };
			}
			return { quarantineRef: folder };
		},
		release: async (mb, id) => {
			await ms.moveMessage(ctx, mb.providerUserId, id, "inbox");
		},
		tag: async (mb, id, on) => {
			await ms.setTag(ctx, mb.providerUserId, id, on);
			return {};
		},
		dueForRenewal: (mb, now) => !mb.subscriptionId || !mb.subscriptionExpiresAt || mb.subscriptionExpiresAt.getTime() - now.getTime() < ms.RENEW_BEFORE_MS,
	};
}

function google(row: ConnectorRow, deps?: HttpDeps): MailProvider {
	const creds = open<GoogleCredentials>(row.sealedCredentials);
	if (!creds?.adminEmail) throw new NotConfiguredError("The connector has no Workspace administrator to act as.");
	const account = (creds.serviceAccountKey ? g.parseServiceAccountKey(creds.serviceAccountKey) : null) ?? googleSharedAccount();
	if (!account) throw new NotConfiguredError("Shield360's Google service account is not set up on this deployment.");
	const ctx: g.GoogleCtx = { account, deps };
	const scopes = row.writeAccess ? GOOGLE_SCOPES.write : GOOGLE_SCOPES.read;
	const address = (mb: MailboxRef) => {
		const a = open<string>(mb.sealedAddress);
		if (!a) throw new ConnectorHttpError("The mailbox's address could not be read.", 400, null);
		return a;
	};
	const token = (mb: MailboxRef) => g.googleToken(ctx, scopes, address(mb));
	return {
		provider: "google",
		async access() {
			await g.googleToken(ctx, GOOGLE_SCOPES.read, creds.adminEmail);
			const write = await g
				.googleToken(ctx, GOOGLE_SCOPES.write, creds.adminEmail)
				.then(() => true)
				.catch(() => false);
			return { read: true, write };
		},
		listMailboxes: (max) => g.listGoogleMailboxes(ctx, creds.adminEmail, scopes, max),
		async watch(mb) {
			const topic = googleTopic();
			if (!topic) throw new ConnectorHttpError("The Pub/Sub topic is not set up on this deployment.", 400, "push_not_configured");
			const w = await g.watchInbox(ctx, await token(mb), address(mb), topic);
			return { subscriptionId: "watch", expiresAt: w.expiresAt, cursor: mb.cursor ?? w.historyId };
		},
		renew(mb) {
			return this.watch(mb);
		},
		unwatch: async (mb) => {
			await g.stopWatch(ctx, await token(mb), address(mb));
		},
		async newMessages(mb, pages) {
			const r = await g.historySince(ctx, await token(mb), address(mb), mb.cursor, pages);
			return { ids: r.ids, cursor: r.historyId, reset: r.reset };
		},
		read: async (mb, id) => g.readGmailMessage(ctx, await token(mb), address(mb), id),
		async quarantine(mb, id) {
			const t = await token(mb);
			const label = mb.quarantineRef || (await g.ensureQuarantineLabel(ctx, t, address(mb)));
			await g.modifyLabels(ctx, t, address(mb), id, [label], ["INBOX"]);
			return { quarantineRef: label };
		},
		async release(mb, id) {
			const t = await token(mb);
			const label = mb.quarantineRef || (await g.ensureQuarantineLabel(ctx, t, address(mb)));
			await g.modifyLabels(ctx, t, address(mb), id, ["INBOX"], [label]);
		},
		async tag(mb, id, on) {
			const t = await token(mb);
			const label = mb.tagRef || (await g.ensureTagLabel(ctx, t, address(mb)));
			await g.modifyLabels(ctx, t, address(mb), id, on ? [label] : [], on ? [] : [label]);
			return { tagRef: label };
		},
		dueForRenewal: (mb, now) => !mb.subscriptionExpiresAt || mb.subscriptionExpiresAt.getTime() - now.getTime() < g.WATCH_RENEW_BEFORE_MS,
	};
}

export type ProviderFactory = (row: ConnectorRow) => MailProvider;

/** The live factory; tests pass their own (with a mocked transport) where it is taken as a parameter. */
export const liveProvider: ProviderFactory = (row) => (row.provider === "google" ? google(row) : microsoft(row));

/** The same, with an injected HTTP transport (tests). */
export const providerWith = (deps: HttpDeps): ProviderFactory => (row) => (row.provider === "google" ? google(row, deps) : microsoft(row, deps));
