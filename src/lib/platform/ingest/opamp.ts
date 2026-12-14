// Talking to the OpAMP server's API (src/opamp-server, server/fleet.go).
//
// The platform is the only caller. In one container the server is on
// localhost; split into roles it is the control service, and the address
// comes from SHIELD360_OPAMP_API_URL. When the server is started with an API
// credential (OPAMP_API_TOKEN), the same value is sent with every request.

export type FleetAgentStatus = {
	id: string;
	status: "applied" | "applying" | "failed" | "unset" | "unknown";
	error?: string;
	current: boolean;
	healthy: boolean;
	instanceOverride: boolean;
};

export type FleetConfigState = {
	config: string;
	agents: FleetAgentStatus[];
	applied?: number;
};

export type PushOutcome = { ok: true; applied: number } | { ok: false; error: string };

type Env = Record<string, string | undefined>;

export const OPAMP_API_TIMEOUT_MS = 5_000;

export function opampApiUrl(env: Env = process.env): string {
	return (env.SHIELD360_OPAMP_API_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
}

/** Headers for an OpAMP API request, with the API credential when one is configured. */
export function opampRequestHeaders(env: Env = process.env): Record<string, string> {
	const headers: Record<string, string> = { "Content-Type": "application/json" };
	const credential = env.OPAMP_API_TOKEN;
	if (credential) headers.Authorization = `Bearer ${credential}`;
	return headers;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

async function call(
	path: string,
	init: RequestInit,
	env: Env,
	fetchImpl: FetchLike
): Promise<{ response: Response | null; error?: string }> {
	try {
		const response = await fetchImpl(`${opampApiUrl(env)}${path}`, {
			...init,
			headers: { ...opampRequestHeaders(env), ...(init.headers as Record<string, string> | undefined) },
			signal: AbortSignal.timeout(OPAMP_API_TIMEOUT_MS),
		});
		return { response };
	} catch (err) {
		return { response: null, error: err instanceof Error ? err.message : String(err) };
	}
}

/** Sends a fleet configuration; every collector without one of its own receives it. */
export async function pushFleetConfig(
	config: string,
	options: { env?: Env; fetchImpl?: FetchLike } = {}
): Promise<PushOutcome> {
	const env = options.env ?? process.env;
	const fetchImpl = options.fetchImpl ?? fetch;
	const { response, error } = await call(
		"/api/fleet/config",
		{ method: "POST", body: JSON.stringify({ config }) },
		env,
		fetchImpl
	);
	if (!response) return { ok: false, error: error || "OpAMP server unreachable" };
	if (!response.ok) {
		const text = (await response.text().catch(() => "")).trim();
		return { ok: false, error: text || `OpAMP server answered ${response.status}` };
	}
	const body = (await response.json().catch(() => ({}))) as Partial<FleetConfigState>;
	return { ok: true, applied: Number(body.applied) || 0 };
}

/** The current fleet configuration and each collector's status; null when the server cannot be reached. */
export async function fetchFleetState(
	options: { env?: Env; fetchImpl?: FetchLike } = {}
): Promise<FleetConfigState | null> {
	const env = options.env ?? process.env;
	const fetchImpl = options.fetchImpl ?? fetch;
	const { response } = await call("/api/fleet/config", { method: "GET" }, env, fetchImpl);
	if (!response || !response.ok) return null;
	const body = (await response.json().catch(() => null)) as FleetConfigState | null;
	if (!body || typeof body !== "object") return null;
	return {
		config: typeof body.config === "string" ? body.config : "",
		agents: Array.isArray(body.agents) ? body.agents : [],
	};
}
