import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { EDGE_CAPTURES_TABLE } from "@/lib/platform/capture/table";
import type { CapturedContents, CapturedCredentialRef, CapturedSideView } from "@/lib/security/event-replay/shared";

// SHIELD: content capture — reading what Edge captured of a few requests,
// for the security event replay only. Held to the tenant's predicate, a time
// window and the request ids (bound parameters), and to a handful of rows.
// What comes back is what ingest kept: credentials are tokens, each with its
// credential store reference; the values stay in the store.

type Row = Record<string, unknown>;

/** How far either side of the event captures are looked for. */
export const CAPTURE_LOOKUP_MS = 10 * 60_000;
export const MAX_CAPTURED_REQUESTS = 20;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,128}$/;
const TOKEN = /^\[[a-z0-9_]{1,40}(?::fp_[0-9a-f]{8})?\]$/;

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};
const flag = (v: unknown) => v === 1 || v === "1" || v === true;

function headers(raw: unknown): [string, string][] {
	try {
		const list = JSON.parse(str(raw) || "[]");
		return Array.isArray(list) ? list.filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && typeof p[1] === "string") : [];
	} catch {
		return [];
	}
}

function refs(raw: unknown): CapturedCredentialRef[] {
	try {
		const list = JSON.parse(str(raw) || "[]");
		if (!Array.isArray(list)) return [];
		return list
			.filter((r) => r && typeof r === "object" && typeof r.token === "string" && TOKEN.test(r.token) && typeof r.ref === "string" && /^[a-z0-9]{8,64}$/i.test(r.ref))
			.map((r) => ({ token: r.token, ref: r.ref, kind: typeof r.kind === "string" ? r.kind : "" }));
	} catch {
		return [];
	}
}

function side(r: Row, prefix: "request" | "response"): CapturedSideView {
	return {
		headers: headers(r[`${prefix}_headers`]),
		body: str(r[`${prefix}_body`]),
		contentType: str(r[`${prefix}_content_type`]),
		size: num(r[`${prefix}_size`]),
		truncated: flag(r[`${prefix}_truncated`]),
		omitted: str(r[`${prefix}_omitted`]),
	};
}

export function toCapturedContents(r: Row): CapturedContents {
	return {
		requestId: str(r.request_id),
		method: str(r.method),
		path: str(r.path),
		status: num(r.status),
		request: side(r, "request"),
		response: side(r, "response"),
		credentials: refs(r.credential_refs),
	};
}

/** The query, built without running it so its shape is tested on its own. */
export function capturedRequestsQuery(tenantId: string, requestIds: string[], at: Date): { sql: string; params: Record<string, unknown> } {
	const ids = Array.from(new Set(requestIds.filter((id) => REQUEST_ID.test(id)))).slice(0, MAX_CAPTURED_REQUESTS);
	const start = new Date(at.getTime() - CAPTURE_LOOKUP_MS);
	const end = new Date(at.getTime() + CAPTURE_LOOKUP_MS);
	return {
		sql: `SELECT request_id, method, path, status, request_headers, request_body, request_content_type, request_size, request_truncated, request_omitted,
			response_headers, response_body, response_content_type, response_size, response_truncated, response_omitted, credential_refs
			FROM ${EDGE_CAPTURES_TABLE} WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(start)} AND occurred_at <= ${ch(end)}
			AND expires_at > now() AND request_id IN {ids:Array(String)} ORDER BY occurred_at LIMIT ${MAX_CAPTURED_REQUESTS}`,
		params: { ids },
	};
}

/** What was captured of these requests, by request id. Empty when nothing was (or the table does not exist yet). */
export async function readCapturedRequests(tenantId: string, requestIds: string[], at: Date): Promise<Record<string, CapturedContents>> {
	const { sql, params } = capturedRequestsQuery(tenantId, requestIds, at);
	if (!(params.ids as string[]).length) return {};
	const { data, err } = await intelligenceDataCollector({ query: sql, query_params: params }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return {};
		throw new Error("Captured contents could not be read.");
	}
	const out: Record<string, CapturedContents> = {};
	for (const row of (Array.isArray(data) ? data : []) as Row[]) {
		const c = toCapturedContents(row);
		if (c.requestId && !out[c.requestId]) out[c.requestId] = c;
	}
	return out;
}
