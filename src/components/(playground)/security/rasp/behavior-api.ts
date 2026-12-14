import { getRequestHeaders } from "@/utils/api";

// SHIELD: behavior profiles — the admin page's and the event detail's calls.
// Presentation only: every route checks the permission and environment again.

export const BEHAVIOR_PROFILE_API = "/api/app-security/rasp/behavior-profile";
export const BEHAVIOR_DECISIONS_API = "/api/app-security/rasp/behavior-profile/decisions";

export type ApiResult = { ok: boolean; status: number; err?: string; data?: unknown };

export async function postJson(url: string, body: unknown): Promise<ApiResult> {
	try {
		const response = await fetch(url, { method: "POST", headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body) });
		const json = (await response.json().catch(() => ({}))) as { err?: string; data?: unknown };
		return { ok: response.ok, status: response.status, err: json.err, data: json.data };
	} catch {
		return { ok: false, status: 0 };
	}
}

/** One change to an app's behavior profile (a decision of the RASP decision queue). */
export const decideBehavior = (body: Record<string, unknown>) => postJson(BEHAVIOR_DECISIONS_API, body);

/** Undoes a behavior decision through the decision queue's undo route. */
export const undoDecision = (id: string) => postJson(`/api/app-security/rasp/queue/decisions/${encodeURIComponent(id)}/undo`, {});
