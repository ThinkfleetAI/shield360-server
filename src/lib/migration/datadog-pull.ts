import getMessage from "@/constants/messages";
import { MIGRATION_LIMITS, MIGRATION_MAX_BYTES } from "@/lib/migration/types";

// SHIELD: migration — reading dashboards, monitors and SLOs straight from a
// Datadog account, with an API key and an application key the person types
// in for this one request.
//
// The keys are used for the requests below and then dropped with the
// request: never stored, never logged, never put in an error, an audit record
// or the answer. Requests go only to Datadog's own API hosts (DATADOG_SITES,
// an allow-list, so a request cannot be pointed anywhere else), follow no
// redirects, time out, and stop reading past the upload limit. What comes
// back is the same document an upload would be, so it goes through the same
// parsing and limits (document.ts).

export const DATADOG_SITES = Object.freeze(["datadoghq.com", "us3.datadoghq.com", "us5.datadoghq.com", "datadoghq.eu", "ap1.datadoghq.com", "ddog-gov.com"] as const);
export type DatadogSite = (typeof DATADOG_SITES)[number];

const KEY = /^[A-Za-z0-9_-]{16,128}$/;
const DASHBOARD_ID = /^[a-z0-9-]{1,40}$/;
const TIMEOUT_MS = 15_000;

export class DatadogPullError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

export type PullInput = { site: DatadogSite; apiKey: string; appKey: string; dashboards: boolean; monitors: boolean; slos: boolean };

/** The pull request from a body; the keys are only checked for shape. Throws DatadogPullError. */
export function parsePullBody(body: unknown): PullInput {
	const m = getMessage();
	const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
	if (!b) throw new DatadogPullError(m.MIG_PULL_INVALID);
	if (typeof b.site !== "string" || !(DATADOG_SITES as readonly string[]).includes(b.site)) throw new DatadogPullError(m.MIG_PULL_SITE);
	if (typeof b.apiKey !== "string" || !KEY.test(b.apiKey) || typeof b.appKey !== "string" || !KEY.test(b.appKey)) throw new DatadogPullError(m.MIG_PULL_KEYS_SHAPE);
	const want = (v: unknown) => v !== false;
	const input = { site: b.site as DatadogSite, apiKey: b.apiKey, appKey: b.appKey, dashboards: want(b.dashboards), monitors: want(b.monitors), slos: want(b.slos) };
	if (!input.dashboards && !input.monitors && !input.slos) throw new DatadogPullError(m.MIG_PULL_NOTHING);
	return input;
}

export const apiBase = (site: DatadogSite) => `https://api.${site}`;

type Fetch = typeof fetch;

async function getJson(fetchImpl: Fetch, input: PullInput, path: string, budget: { bytes: number }): Promise<unknown> {
	const m = getMessage();
	let res: Response;
	try {
		res = await fetchImpl(`${apiBase(input.site)}${path}`, {
			method: "GET",
			headers: { "DD-API-KEY": input.apiKey, "DD-APPLICATION-KEY": input.appKey, Accept: "application/json" },
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
	} catch {
		throw new DatadogPullError(m.MIG_PULL_UNREACHABLE, 502);
	}
	if (res.status === 401 || res.status === 403) throw new DatadogPullError(m.MIG_PULL_KEYS_REFUSED, 400);
	if (res.status === 429) throw new DatadogPullError(m.MIG_PULL_RATE_LIMITED, 429);
	if (res.status < 200 || res.status >= 300) throw new DatadogPullError(m.MIG_PULL_FAILED(res.status), 502);
	const text = await res.text();
	budget.bytes += text.length;
	if (budget.bytes > MIGRATION_MAX_BYTES) throw new DatadogPullError(m.MIG_INPUT_TOO_LARGE(MIGRATION_MAX_BYTES / 1024 / 1024), 413);
	try {
		return JSON.parse(text);
	} catch {
		throw new DatadogPullError(m.MIG_PULL_FAILED(res.status), 502);
	}
}

/** The account's dashboards, monitors and SLOs as one export document. */
export async function pullFromDatadog(input: PullInput, fetchImpl: Fetch = fetch): Promise<{ dashboards: unknown[]; monitors: unknown[]; slos: unknown[] }> {
	const budget = { bytes: 0 };
	const out = { dashboards: [] as unknown[], monitors: [] as unknown[], slos: [] as unknown[] };
	if (input.dashboards) {
		const list = (await getJson(fetchImpl, input, "/api/v1/dashboard", budget)) as { dashboards?: { id?: unknown }[] } | null;
		const ids = (Array.isArray(list?.dashboards) ? list!.dashboards : [])
			.map((d) => (typeof d?.id === "string" ? d.id : ""))
			.filter((id) => DASHBOARD_ID.test(id))
			.slice(0, MIGRATION_LIMITS.dashboards);
		for (const id of ids) out.dashboards.push(await getJson(fetchImpl, input, `/api/v1/dashboard/${encodeURIComponent(id)}`, budget));
	}
	if (input.monitors) {
		const monitors = await getJson(fetchImpl, input, `/api/v1/monitor?page=0&page_size=${MIGRATION_LIMITS.monitors}`, budget);
		out.monitors = Array.isArray(monitors) ? monitors.slice(0, MIGRATION_LIMITS.monitors) : [];
	}
	if (input.slos) {
		const slos = (await getJson(fetchImpl, input, `/api/v1/slo?limit=${MIGRATION_LIMITS.slos}`, budget)) as { data?: unknown[] } | null;
		out.slos = Array.isArray(slos?.data) ? slos!.data.slice(0, MIGRATION_LIMITS.slos) : [];
	}
	return out;
}
