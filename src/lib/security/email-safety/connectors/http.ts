import { gatewayFetch } from "@/lib/platform/agent-gateway/http";
import { retryDelayMs } from "@/lib/platform/m365-copilot/graph";
import type { EmailConnectorHealthCode } from "./types";

// SHIELD: email connectors — every call to Microsoft or Google goes through
// here. The transport is injectable, so tests never reach either provider.
// The default checks each hop against the SSRF rules (gatewayFetch), retries
// throttling (429/503/504) after the wait the provider asks for, a few
// times, and then fails with a ConnectorHttpError the connector turns into a
// plain health sentence ("rate limited", "consent revoked"). Response bodies
// are never logged: they hold mail.

export type HttpResponse = { status: number; headers: Headers; text: string };
export type Transport = (url: string, init: RequestInit) => Promise<HttpResponse>;

export type HttpDeps = {
	transport?: Transport;
	sleep?: (ms: number) => Promise<void>;
	retries?: number;
};

export class ConnectorHttpError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly health: EmailConnectorHealthCode | null,
		readonly code?: string
	) {
		super(message);
		this.name = "ConnectorHttpError";
	}
}

const defaultTransport: Transport = async (url, init) => {
	const res = await gatewayFetch(url, init, {}, { maxBytes: 8 * 1024 * 1024, timeoutMs: 20_000 });
	return { status: res.status, headers: res.headers, text: res.body.toString("utf8") };
};

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const RETRYABLE = (s: number) => s === 429 || s === 503 || s === 504;

/** The provider's error code and message, short. Never the body itself. */
export function providerError(text: string): { code: string; message: string } {
	try {
		const p = JSON.parse(text) as { error?: { code?: unknown; message?: unknown; status?: unknown } | string; error_description?: unknown };
		if (typeof p.error === "string") return { code: p.error.slice(0, 80), message: String(p.error_description ?? p.error).slice(0, 200) };
		if (p.error && typeof p.error === "object") return { code: String(p.error.code ?? p.error.status ?? "").slice(0, 80), message: String(p.error.message ?? "").slice(0, 200) };
	} catch {
		/* not JSON */
	}
	return { code: "", message: "" };
}

/** What a failed response means for the connector's health. */
export function healthOf(status: number, code: string): EmailConnectorHealthCode | null {
	if (status === 429) return "rate_limited";
	if (status === 503 || status === 504 || status >= 500) return "provider_unavailable";
	// Microsoft: AADSTS65001 (no consent), 700016 (app not in tenant), 7000112 (app disabled); invalid_client/unauthorized_client.
	if (/AADSTS(65001|700016|7000112|500011)|invalid_client|unauthorized_client|access_denied|consent/i.test(code)) return "consent_revoked";
	if (status === 401) return "consent_revoked";
	if (status === 403) return "consent_revoked";
	return null;
}

export async function connectorFetch(url: string, init: RequestInit, deps: HttpDeps = {}, what = "request"): Promise<HttpResponse> {
	const transport = deps.transport ?? defaultTransport;
	const sleep = deps.sleep ?? defaultSleep;
	const retries = deps.retries ?? 3;
	for (let attempt = 0; ; attempt++) {
		const res = await transport(url, init);
		if (!RETRYABLE(res.status)) return res;
		if (attempt >= retries) throw new ConnectorHttpError(`${what} was throttled (HTTP ${res.status}).`, res.status, healthOf(res.status, ""));
		await sleep(retryDelayMs(res.headers, attempt));
	}
}

/** A JSON call; a non-2xx answer throws with the provider's code (never its body). */
export async function connectorJson<T>(url: string, init: RequestInit, deps: HttpDeps = {}, what = "request"): Promise<T> {
	const res = await connectorFetch(url, init, deps, what);
	if (res.status < 200 || res.status >= 300) {
		const err = providerError(res.text);
		throw new ConnectorHttpError(`${what} failed (HTTP ${res.status}${err.code ? `, ${err.code}` : ""}).`, res.status, healthOf(res.status, `${err.code} ${err.message}`), err.code);
	}
	if (!res.text) return null as T;
	try {
		return JSON.parse(res.text) as T;
	} catch {
		throw new ConnectorHttpError(`${what} did not return JSON.`, res.status, null);
	}
}

/** The roles (application permissions) an app-only token carries. Read from our own token over TLS, not trusted for anything else. */
export function tokenRoles(token: string): string[] {
	const part = token.split(".")[1];
	if (!part) return [];
	try {
		const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { roles?: unknown };
		return Array.isArray(claims.roles) ? claims.roles.filter((r): r is string => typeof r === "string") : [];
	} catch {
		return [];
	}
}
