import { gatewayFetch, type GatewayResponse, type NetworkPolicy } from "@/lib/platform/agent-gateway/http";

// SHIELD: Microsoft 365 Copilot — talking to Microsoft Graph and the Office
// 365 Management Activity API with one app registration's client
// credentials.
//
// Throttling: Graph answers 429 with a Retry-After header in seconds
// (learn.microsoft.com/graph/throttling); the Management Activity API answers
// 429 too. A throttled or briefly unavailable request is retried after the
// time the service asks for, or with exponential backoff when it names none,
// a few times, then the sync fails with a message saying it was throttled —
// the scheduler retries a failed connector within the hour.

export type M365Credentials = { tenantId: string; clientId: string; clientSecret: string };

export type M365Options = {
	authorityBase?: string;
	graphBase?: string;
	graphBetaBase?: string;
	manageBase?: string;
	/** Injected in tests so retries do not wait. */
	sleep?: (ms: number) => Promise<void>;
	/** Retries after the first attempt. */
	retries?: number;
} & NetworkPolicy;

export class M365SourceError extends Error {
	constructor(message: string, readonly status?: number) {
		super(message);
		this.name = "M365SourceError";
	}
}

const TENANT = /^[A-Za-z0-9.-]{1,253}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Longest wait a Retry-After may ask for before the sync gives up for this run. */
export const MAX_RETRY_WAIT_MS = 60_000;
const DEFAULT_RETRIES = 4;

const trim = (url: string) => url.replace(/\/+$/, "");
export const authorityOf = (o: M365Options) => trim(o.authorityBase || "https://login.microsoftonline.com");
export const graphOf = (o: M365Options) => trim(o.graphBase || "https://graph.microsoft.com/v1.0");
export const graphBetaOf = (o: M365Options) => trim(o.graphBetaBase || "https://graph.microsoft.com/beta");
export const manageOf = (o: M365Options) => trim(o.manageBase || "https://manage.office.com");

export const isGuid = (value: string) => GUID.test(value);

/** The wait a throttled response asks for: Retry-After in seconds or as a date, else exponential backoff. */
export function retryDelayMs(headers: Headers | null, attempt: number, now = Date.now()): number {
	const raw = headers?.get("retry-after");
	if (raw) {
		const seconds = Number(raw);
		if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_WAIT_MS);
		const at = Date.parse(raw);
		if (Number.isFinite(at)) return Math.min(Math.max(at - now, 0), MAX_RETRY_WAIT_MS);
	}
	return Math.min(1000 * 2 ** attempt, MAX_RETRY_WAIT_MS);
}

const RETRYABLE = (status: number) => status === 429 || status === 503 || status === 504;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One request, retried while the service is throttling. */
export async function m365Fetch(url: string, init: RequestInit, o: M365Options): Promise<GatewayResponse> {
	const retries = o.retries ?? DEFAULT_RETRIES;
	const sleep = o.sleep ?? defaultSleep;
	for (let attempt = 0; ; attempt++) {
		const res = await gatewayFetch(url, init, o, { maxBytes: 20 * 1024 * 1024 });
		if (!RETRYABLE(res.status)) return res;
		if (attempt >= retries) {
			throw new M365SourceError(
				res.status === 429
					? "Microsoft is throttling requests from this app. The next sync will continue where this one stopped."
					: `Microsoft was unavailable (HTTP ${res.status}). The next sync will try again.`,
				res.status
			);
		}
		await sleep(retryDelayMs(res.headers, attempt));
	}
}

/** Microsoft's error message from a response body, short. */
function errorText(res: GatewayResponse): string {
	const text = res.body.toString("utf8");
	try {
		const parsed = JSON.parse(text) as { error?: { message?: string; code?: string } | string; error_description?: string; Message?: string };
		const err = parsed.error;
		const message = typeof err === "object" ? err?.message || err?.code : parsed.error_description || err || parsed.Message;
		if (message) return String(message).slice(0, 200);
	} catch {
		/* not JSON */
	}
	return text.slice(0, 200);
}

export async function m365Json<T>(url: string, init: RequestInit, o: M365Options, what: string): Promise<{ data: T; headers: Headers }> {
	const res = await m365Fetch(url, init, o);
	if (res.status < 200 || res.status >= 300) {
		throw new M365SourceError(`${what} failed (HTTP ${res.status}): ${errorText(res)}`, res.status);
	}
	try {
		return { data: JSON.parse(res.body.toString("utf8") || "null") as T, headers: res.headers };
	} catch {
		throw new M365SourceError(`${what} did not return JSON.`);
	}
}

/** An app-only token for one resource (".default" asks for the application permissions granted to the app). */
export async function m365Token(c: M365Credentials, resource: "graph" | "manage", o: M365Options): Promise<string> {
	if (!c.tenantId || !c.clientId || !c.clientSecret) throw new M365SourceError("Set the directory (tenant) id, the application (client) id and a client secret.");
	if (!TENANT.test(c.tenantId)) throw new M365SourceError("That is not a directory (tenant) id.");
	const scope = resource === "graph" ? "https://graph.microsoft.com/.default" : `${manageOf(o)}/.default`;
	const { data } = await m365Json<{ access_token?: string }>(
		`${authorityOf(o)}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret, scope }).toString(),
		},
		o,
		"Microsoft sign-in"
	);
	if (!data?.access_token) throw new M365SourceError("Microsoft returned no access token.");
	return data.access_token;
}

/** Every page of an OData collection, up to `max` items. */
export async function m365All<T>(url: string, bearer: string, o: M365Options, what: string, max: number, headers: Record<string, string> = {}): Promise<T[]> {
	const out: T[] = [];
	let next: string | undefined = url;
	while (next && out.length < max) {
		const { data }: { data: { value?: T[]; "@odata.nextLink"?: string } } = await m365Json(next, { headers: { Authorization: `Bearer ${bearer}`, ...headers } }, o, what);
		out.push(...(data?.value || []));
		next = data?.["@odata.nextLink"];
	}
	return out.slice(0, max);
}
