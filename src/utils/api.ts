import { useRootStore } from "@/store";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { isCacheableTelemetryUrl, withTelemetryRequestCache } from "@/utils/telemetry-request-cache";
// SHIELD: plans — a 402 with upgrade:true opens the upgrade prompt.
import { announceIfUpgradeRequired } from "@/utils/upgrade-required";
import getMessage from "@/constants/messages";
import {
	friendlyTelemetryError,
	isAbortError,
	TelemetryRequestCancelled,
} from "@/utils/telemetry-error";
import { selectDatabaseConfigForEnvironment, selectedEnvironment } from "@/lib/tenancy/active-environment";

type GET_DATA = {
	body?: string;
	method?: "GET" | "POST" | "PUT" | "PATCH";
	url: string;
	data?: Record<string, unknown>;
	/** SHIELD: lets the caller cancel a Telemetry read (Cancel on the list). */
	signal?: AbortSignal;
};

// SHIELD: how long the browser waits for a Telemetry read. The server stops a
// ClickHouse read at 60 s (tenancy/clickhouse-guardrails.ts), so waiting less
// only throws away an answer that was on its way.
export const TELEMETRY_REQUEST_TIMEOUT_MS = 60_000;

// SHIELD: the environment the header shows, and that environment's config.
// Never another environment's config: no match sends no database id.
function getSelectedEnvironment() {
	const project = useRootStore.getState().project;
	return selectedEnvironment(project?.current?.id, project?.currentEnvironment);
}

export function getActiveDatabaseConfigId() {
	const list = useRootStore.getState().databaseConfig.list;
	return selectDatabaseConfigForEnvironment(Array.isArray(list) ? list : [], getSelectedEnvironment())?.id;
}

/** Parse fetch body; successful responses must be JSON (not HTML login pages). */
function parseFetchBody(raw: string, ok: boolean) {
	if (!raw.trim()) return null;
	try {
		return JSON.parse(raw);
	} catch {
		if (ok) {
			throw new Error("Unexpected non-JSON response from server.");
		}
		return raw;
	}
}

function getShield360ContextHeaders() {
	if (typeof window === "undefined") return {};

	const state = useRootStore.getState();
	const headers: Record<string, string> = {};
	const organisationId = state.organisation.current?.id;
	const projectId = state.project.current?.id;
	const databaseConfigId = getActiveDatabaseConfigId();
	const environment = getSelectedEnvironment();

	if (organisationId) headers[SHIELD360_CONTEXT_HEADERS.organisationId] = organisationId;
	if (projectId) headers[SHIELD360_CONTEXT_HEADERS.projectId] = projectId;
	if (databaseConfigId) headers[SHIELD360_CONTEXT_HEADERS.databaseConfigId] = databaseConfigId;
	if (environment) headers[SHIELD360_CONTEXT_HEADERS.environment] = environment;

	return headers;
}

export function getRequestHeaders(headers?: Record<string, string>) {
	return {
		...getShield360ContextHeaders(),
		...(headers || {}),
	};
}

export async function getData({ body, method = "POST", url, data, signal }: GET_DATA) {
	const payload = body || (data ? JSON.stringify(data) : undefined);
	const hasBody = !!payload;
	const environment = getShield360ContextHeaders()[SHIELD360_CONTEXT_HEADERS.environment];
	// Keep environment out of the request URL, but include it in the client cache
	// identity so switching environments cannot reuse another environment's data.
	const cacheUrl = environment ? `${url}::${environment}` : url;

	if (signal?.aborted) throw new TelemetryRequestCancelled();

	const pending = withTelemetryRequestCache(cacheUrl, payload, async () => {
		const isTelemetry = isCacheableTelemetryUrl(url);
		const controller = isTelemetry || signal ? new AbortController() : undefined;
		let timedOut = false;
		const timeout =
			controller && isTelemetry
				? setTimeout(() => {
					timedOut = true;
					controller.abort();
				}, TELEMETRY_REQUEST_TIMEOUT_MS)
			: undefined;
		const cancel = () => controller?.abort();
		signal?.addEventListener("abort", cancel, { once: true });
		try {
			const res = await fetch(url, {
				body: payload,
				method,
				signal: controller?.signal,
				headers: getRequestHeaders(
					hasBody ? { "Content-Type": "application/json" } : undefined
				),
			});
			const raw = await res.text();
			const parsed = parseFetchBody(raw, res.ok);
			if (!res.ok) {
				announceIfUpgradeRequired(res.status, parsed);
				const error = parsed as any;
				throw new Error(
					typeof error === "string"
						? error
						: error?.err || error?.error || error?.message || `Request failed (${res.status})`
				);
			}
			if (parsed === null) throw new Error("The telemetry service returned an empty response.");
			return parsed;
		} catch (err) {
			// SHIELD: an aborted read never shows the browser's own words
			// ("signal is aborted without reason"), nor does an engine error.
			if (isAbortError(err)) {
				throw signal?.aborted && !timedOut
					? new TelemetryRequestCancelled()
					: new Error(getMessage().QUERY_TOOK_TOO_LONG);
			}
			throw new Error(friendlyTelemetryError(err));
		} finally {
			if (timeout !== undefined) clearTimeout(timeout);
			signal?.removeEventListener("abort", cancel);
		}
	});
	if (!signal) return pending;
	// A request shared with another caller (the cache coalesces identical
	// reads) may not be this caller's fetch to abort; stop waiting for it anyway.
	return new Promise((resolve, reject) => {
		const onAbort = () => reject(new TelemetryRequestCancelled());
		signal.addEventListener("abort", onAbort, { once: true });
		pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

type POST_DATA = {
	url: string;
	data: Record<string, unknown>;
};

export async function postData({ url, data }: POST_DATA) {
	const res = await fetch(url, {
		method: "POST",
		headers: getRequestHeaders({ "Content-Type": "application/json" }),
		body: JSON.stringify(data),
	});
	const raw = await res.text();
	const parsed = parseFetchBody(raw, res.ok);
	if (!res.ok) {
		announceIfUpgradeRequired(res.status, parsed);
		const error = parsed as any;
		throw new Error(
			typeof error === "string" ? error : error?.err || error?.error || error?.message || `Request failed (${res.status})`
		);
	}
	if (parsed === null) throw new Error("The telemetry service returned an empty response.");
	return parsed;
}

type DELETE_DATA = {
	url: string;
};

export async function deleteData({ url }: DELETE_DATA) {
	const res = await fetch(url, {
		method: "DELETE",
		headers: getRequestHeaders(),
	});
	const raw = await res.text();
	const parsed = parseFetchBody(raw, res.ok);
	if (!res.ok) {
		announceIfUpgradeRequired(res.status, parsed);
		const error = parsed as any;
		throw new Error(
			typeof error === "string" ? error : error?.err || error?.error || error?.message || `Request failed (${res.status})`
		);
	}
	if (parsed === null) throw new Error("The telemetry service returned an empty response.");
	return parsed;
}
