import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { getSettings } from "../service";
import { cleanDomain } from "../settings";
import { googlePushAuth, googleSharedAccount, googleTopic, microsoftConsentRedirect, microsoftNotificationUrl, microsoftSharedApp } from "./config";
import { parseServiceAccountKey } from "./google";
import { adminConsentUrl, isTenantId } from "./microsoft";
import { liveProvider, type ProviderFactory } from "./provider";
import { CONNECTOR_SELECT, connectorById, newWebhookSecret, open, seal, stateHash, stateMatches, toView, type ConnectorRow, type GoogleCredentials, type MicrosoftCredentials } from "./store";
import { resetWatches, syncConnector } from "./sync";
import { GOOGLE_SCOPES, MICROSOFT_PERMISSIONS, isConnectorMode, modeNeedsWrite, type EmailConnectorMode, type EmailConnectorView } from "./types";

// SHIELD: email connectors — connecting, changing the mode, and the
// admin-consent round trip. The routes have already checked collector.manage
// and parsed the body with the parsers below; everything sent is checked
// again here before anything is stored.

const CONSENT_TTL_MS = 15 * 60 * 1000;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>"]{1,64}@[a-z0-9.-]{3,253}$/i;

export type Who = { organisationId: string; userId: string; databaseConfigId: string };

export type ConnectInput =
	| { provider: "microsoft"; mode: EmailConnectorMode; own: null }
	| { provider: "microsoft"; mode: EmailConnectorMode; own: { tenantId: string; clientId: string; clientSecret: string } }
	| { provider: "google"; mode: EmailConnectorMode; domain: string; adminEmail: string; serviceAccountKey: string | null };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Reads a connect request. A field that is not one is named (the route answers 400). */
export function parseConnect(body: unknown): { ok: true; input: ConnectInput } | { ok: false; field: string } {
	if (!isObj(body)) return { ok: false, field: "body" };
	const mode = body.mode === undefined ? "monitor" : body.mode;
	if (!isConnectorMode(mode)) return { ok: false, field: "mode" };
	if (body.provider === "microsoft") {
		for (const k of Object.keys(body)) if (!["provider", "mode", "own"].includes(k)) return { ok: false, field: k.slice(0, 40) };
		if (body.own === undefined || body.own === null) return { ok: true, input: { provider: "microsoft", mode, own: null } };
		if (!isObj(body.own)) return { ok: false, field: "own" };
		const { tenantId, clientId, clientSecret } = body.own;
		if (typeof tenantId !== "string" || !GUID.test(tenantId.trim())) return { ok: false, field: "tenantId" };
		if (typeof clientId !== "string" || !GUID.test(clientId.trim())) return { ok: false, field: "clientId" };
		if (typeof clientSecret !== "string" || clientSecret.length < 8 || clientSecret.length > 512) return { ok: false, field: "clientSecret" };
		return { ok: true, input: { provider: "microsoft", mode, own: { tenantId: tenantId.trim().toLowerCase(), clientId: clientId.trim().toLowerCase(), clientSecret } } };
	}
	if (body.provider === "google") {
		for (const k of Object.keys(body)) if (!["provider", "mode", "domain", "adminEmail", "serviceAccountKey"].includes(k)) return { ok: false, field: k.slice(0, 40) };
		const domain = typeof body.domain === "string" ? cleanDomain(body.domain) : null;
		if (!domain) return { ok: false, field: "domain" };
		if (typeof body.adminEmail !== "string" || !EMAIL.test(body.adminEmail.trim())) return { ok: false, field: "adminEmail" };
		let key: string | null = null;
		if (body.serviceAccountKey !== undefined && body.serviceAccountKey !== null && body.serviceAccountKey !== "") {
			if (typeof body.serviceAccountKey !== "string" || body.serviceAccountKey.length > 10_000 || !parseServiceAccountKey(body.serviceAccountKey)) return { ok: false, field: "serviceAccountKey" };
			key = body.serviceAccountKey;
		}
		return { ok: true, input: { provider: "google", mode, domain, adminEmail: body.adminEmail.trim().toLowerCase(), serviceAccountKey: key } };
	}
	return { ok: false, field: "provider" };
}

export type ConnectOutcome =
	| { ok: true; connector: EmailConnectorView; consentUrl: string | null }
	| { ok: false; refusal: "not_available" | "quarantine_not_allowed" | "no_public_url" | "push_not_configured" };

async function upsertConnector(who: Who, provider: "microsoft" | "google", data: Record<string, unknown>): Promise<ConnectorRow> {
	const existing = await prisma.emailConnector.findUnique({ where: { organisationId_provider: { organisationId: who.organisationId, provider } }, select: { id: true, sealedWebhookSecret: true } });
	const common = { databaseConfigId: who.databaseConfigId, updatedByUserId: who.userId, ...data };
	if (existing) return (await prisma.emailConnector.update({ where: { id: existing.id }, data: { ...common, sealedWebhookSecret: existing.sealedWebhookSecret ?? seal(newWebhookSecret()) }, select: CONNECTOR_SELECT })) as ConnectorRow;
	return (await prisma.emailConnector.create({ data: { organisationId: who.organisationId, provider, createdByUserId: who.userId, sealedWebhookSecret: seal(newWebhookSecret()), ...common }, select: CONNECTOR_SELECT })) as ConnectorRow;
}

/** A consent state: which of Shield360's apps it is for, and a nonce. Only its keyed hash is stored. */
function consentState(app: "read" | "write"): string {
	return `${app}.${randomBytes(24).toString("base64url")}`;
}

/** The admin-consent link for Shield360's read or write app, with a fresh state bound to this connector. */
export async function consentLink(row: ConnectorRow, app: "read" | "write", now = new Date()): Promise<string | null> {
	const shared = microsoftSharedApp(app);
	const redirect = microsoftConsentRedirect();
	if (!shared || !redirect.startsWith("https://")) return null;
	const state = consentState(app);
	await prisma.emailConnector.update({ where: { id: row.id }, data: { consentStateHash: stateHash(state), consentExpiresAt: new Date(now.getTime() + CONSENT_TTL_MS) } });
	return adminConsentUrl(shared.clientId, redirect, state);
}

export async function connect(who: Who, input: ConnectInput, factory: ProviderFactory = liveProvider, now = new Date()): Promise<ConnectOutcome> {
	if (input.mode === "quarantine" && !(await getSettings(who.organisationId)).quarantineAllowed) return { ok: false, refusal: "quarantine_not_allowed" };
	if (input.provider === "microsoft") {
		if (!microsoftNotificationUrl().startsWith("https://")) return { ok: false, refusal: "no_public_url" };
		if (!input.own) {
			if (!microsoftSharedApp("read")) return { ok: false, refusal: "not_available" };
			const row = await upsertConnector(who, "microsoft", { mode: input.mode, status: "pending", sealedCredentials: seal({ kind: "shared" } satisfies MicrosoftCredentials), lastReconcileAt: null });
			const url = await consentLink(row, modeNeedsWrite(input.mode) && microsoftSharedApp("write") ? "write" : "read", now);
			if (!url) return { ok: false, refusal: "not_available" };
			return { ok: true, connector: toView(row), consentUrl: url };
		}
		const row = await upsertConnector(who, "microsoft", {
			mode: input.mode,
			status: "connected",
			tenantRef: input.own.tenantId,
			sealedCredentials: seal({ kind: "own", clientId: input.own.clientId, clientSecret: input.own.clientSecret } satisfies MicrosoftCredentials),
			lastReconcileAt: null,
			health: [],
		});
		await syncConnector(row, factory, now, true);
		return { ok: true, connector: toView((await connectorById(who.organisationId, row.id))!), consentUrl: null };
	}
	if (!input.serviceAccountKey && !googleSharedAccount()) return { ok: false, refusal: "not_available" };
	if (!googleTopic() || !googlePushAuth()) return { ok: false, refusal: "push_not_configured" };
	const row = await upsertConnector(who, "google", {
		mode: input.mode,
		status: "connected",
		tenantRef: input.domain,
		sealedCredentials: seal({ adminEmail: input.adminEmail, ...(input.serviceAccountKey ? { serviceAccountKey: input.serviceAccountKey } : {}) } satisfies GoogleCredentials),
		lastReconcileAt: null,
		health: [],
	});
	await syncConnector(row, factory, now, true);
	return { ok: true, connector: toView((await connectorById(who.organisationId, row.id))!), consentUrl: null };
}

export type ConsentParams = { state: string | null; tenant: string | null; adminConsent: string | null; error: string | null };

/** The redirect back from Microsoft's admin consent. Answers where to send the browser, with a result code. */
export async function finishConsent(who: Omit<Who, "databaseConfigId">, params: ConsentParams, factory: ProviderFactory = liveProvider, now = new Date()): Promise<"connected" | "write_granted" | "denied" | "expired" | "invalid" | "tenant_mismatch"> {
	const row = (await prisma.emailConnector.findUnique({ where: { organisationId_provider: { organisationId: who.organisationId, provider: "microsoft" } }, select: { ...CONNECTOR_SELECT, consentStateHash: true, consentExpiresAt: true } })) as (ConnectorRow & { consentStateHash: string | null; consentExpiresAt: Date | null }) | null;
	if (!row || !params.state || params.state.length > 200 || !row.consentStateHash) return "invalid";
	if (!stateMatches(params.state, row.consentStateHash)) return "invalid";
	await prisma.emailConnector.update({ where: { id: row.id }, data: { consentStateHash: null, consentExpiresAt: null } });
	if (!row.consentExpiresAt || row.consentExpiresAt < now) return "expired";
	if (params.error || params.adminConsent?.toLowerCase() !== "true") return "denied";
	if (!isTenantId(params.tenant)) return "invalid";
	const tenant = params.tenant.toLowerCase();
	if (row.tenantRef && row.tenantRef !== tenant) return "tenant_mismatch";
	const write = params.state.startsWith("write.");
	// The protect app replaces the read app: its subscriptions are made afresh (Graph ties them to the app).
	if (write && !row.writeAccess) {
		let old: ReturnType<ProviderFactory> | null = null;
		try {
			old = factory(row);
		} catch {
			old = null;
		}
		await resetWatches(row, old);
	}
	const updated = (await prisma.emailConnector.update({
		where: { id: row.id },
		data: { tenantRef: tenant, status: "connected", writeAccess: write || row.writeAccess, updatedByUserId: who.userId, lastReconcileAt: null },
		select: CONNECTOR_SELECT,
	})) as ConnectorRow;
	await syncConnector(updated, factory, now, true).catch(() => undefined);
	return write ? "write_granted" : "connected";
}

export type ModeOutcome = { ok: true; connector: EmailConnectorView; consentUrl: string | null } | { ok: false; refusal: "not_found" | "quarantine_not_allowed" };

/** Changes the mode. A mode that changes mail needs write access: for Shield360's app that is a second consent (the link is returned). */
export async function changeMode(who: Who, id: string, mode: EmailConnectorMode, factory: ProviderFactory = liveProvider, now = new Date()): Promise<ModeOutcome> {
	const row = await connectorById(who.organisationId, id);
	if (!row) return { ok: false, refusal: "not_found" };
	if (mode === "quarantine" && !(await getSettings(who.organisationId)).quarantineAllowed) return { ok: false, refusal: "quarantine_not_allowed" };
	await prisma.emailConnector.update({ where: { id }, data: { mode, updatedByUserId: who.userId } });
	const next = { ...row, mode };
	let consentUrl: string | null = null;
	const shared = row.provider === "microsoft" && (open<MicrosoftCredentials>(row.sealedCredentials)?.kind ?? "shared") === "shared";
	if (modeNeedsWrite(mode) && !row.writeAccess && shared) consentUrl = await consentLink(next, "write", now);
	if (row.status !== "pending") await syncConnector(next, factory, now, true).catch(() => undefined);
	return { ok: true, connector: toView((await connectorById(who.organisationId, id))!), consentUrl };
}

/** What the console shows about what this deployment offers and asks for. */
export function connectorOffer() {
	const account = googleSharedAccount();
	return {
		available: { microsoftShared: !!microsoftSharedApp("read"), googleShared: !!account, googlePush: !!googleTopic() && !!googlePushAuth() },
		google: { clientId: account?.client_id ?? null, readScopes: GOOGLE_SCOPES.read, writeScopes: GOOGLE_SCOPES.write },
		microsoft: { readPermissions: MICROSOFT_PERMISSIONS.read, writePermissions: MICROSOFT_PERMISSIONS.write },
	};
}
