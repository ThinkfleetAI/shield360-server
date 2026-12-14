import { publicOrigin } from "@/lib/sso/settings";
import { parseServiceAccountKey, type ServiceAccountKey } from "./google";
import type { MicrosoftApp } from "./microsoft";
import { GOOGLE_PUSH_PATH, MICROSOFT_CONSENT_CALLBACK_PATH, MICROSOFT_NOTIFICATIONS_PATH } from "./types";

// SHIELD: email connectors — what the deployment provides. On the hosted
// service these are Shield360's own multi-tenant Entra apps (one that reads,
// one that may change mail) and its Google service account and Pub/Sub topic;
// a self-hosted install sets its own, or each organization brings its own
// Microsoft app registration. Read by name at call time, never logged.

type Env = Record<string, string | undefined>;

export function microsoftSharedApp(kind: "read" | "write", env: Env = process.env): MicrosoftApp | null {
	const prefix = kind === "read" ? "SHIELD360_M365_MAIL_READ" : "SHIELD360_M365_MAIL_PROTECT";
	const clientId = (env[`${prefix}_CLIENT_ID`] || "").trim();
	const clientSecret = env[`${prefix}_CLIENT_SECRET`] || "";
	return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function googleSharedAccount(env: Env = process.env): ServiceAccountKey | null {
	return parseServiceAccountKey(env.SHIELD360_GOOGLE_MAIL_SERVICE_ACCOUNT_KEY);
}

/** The Pub/Sub topic watches publish to: projects/<project>/topics/<topic>. */
export function googleTopic(env: Env = process.env): string | null {
	const t = (env.SHIELD360_GOOGLE_MAIL_PUBSUB_TOPIC || "").trim();
	return /^projects\/[a-z][a-z0-9-]{4,61}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/.test(t) ? t : null;
}

export function googlePushAuth(env: Env = process.env): { audience: string; serviceAccountEmail: string } | null {
	const serviceAccountEmail = (env.SHIELD360_GOOGLE_MAIL_PUSH_SERVICE_ACCOUNT || "").trim();
	const audience = (env.SHIELD360_GOOGLE_MAIL_PUSH_AUDIENCE || "").trim() || (publicOrigin(env) ? `${publicOrigin(env)}${GOOGLE_PUSH_PATH}` : "");
	return serviceAccountEmail && audience ? { audience, serviceAccountEmail } : null;
}

export const microsoftNotificationUrl = (env: Env = process.env) => (publicOrigin(env) ? `${publicOrigin(env)}${MICROSOFT_NOTIFICATIONS_PATH}` : "");
export const microsoftConsentRedirect = (env: Env = process.env) => (publicOrigin(env) ? `${publicOrigin(env)}${MICROSOFT_CONSENT_CALLBACK_PATH}` : "");
