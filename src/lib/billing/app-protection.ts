import { isCloudEdition } from "@/lib/edition";

// SHIELD: free app protection (SaaS) — the neutral extension point shared code
// calls around the free tool: WAF and runtime protection (RASP) for the plan's
// production apps, for an organisation without the Security module. Only the
// hosted SaaS has it (lib/base316/app-protection.ts); everywhere else — the
// community edition, a self-hosted install under licence — every view is null
// (the full view), every refusal absent and every gate open, without loading
// any billing code.
//
// Three parts:
//   - the narrower view of the shared WAF & RASP routes (lib/modules/routes.ts
//     SHARED_API_ROUTES): what the plan includes, and a refusal for an app
//     beyond the plan's count;
//   - the monthly cap on stored WAF and RASP events, applied at ingest. Only
//     storing stops past it: nothing here is ever on an enforcement path (the
//     SDKs' signed config, Edge's settings and the guard checks never read it);
//   - the plan's retention for those events.
//
// Never throws, and fails open: when the plan, the modules or the counts
// cannot be read, nothing is refused and every event is stored.

/** The code a route answers with when an app is beyond the plan's protected apps. */
export const APP_PROTECTION_LIMIT_CODE = "app_protection_limit";

/** The stored-events allowance this month. */
export type ProtectionEventsMeter = {
	allowed: number;
	used: number;
	/** Storing has stopped for the month; protection has not. */
	capped: boolean;
	/** When counting starts again (the next calendar month, UTC). */
	resetsAt: string;
};

/** What the free tool includes for an organisation; null where the full module applies. */
export type FreeProtectionView = {
	/** The plan's production apps: how many apps may be protected. Null: no limit. */
	limit: number | null;
	/** Apps with runtime protection switched on, across the organization's environments. */
	apps: string[];
	/** Null when there is no cap (or it cannot be read). */
	events: ProtectionEventsMeter | null;
	/** Days WAF and RASP events are kept; null when the plan does not say. */
	retentionDays: number | null;
};

/** One ingest request's share of the cap: how many of `count` events may be stored. */
export type ProtectionEventGate = (count: number) => Promise<number>;

async function hosted() {
	if (!isCloudEdition()) return null;
	return import("@/lib/base316/app-protection");
}

/** The narrower view this request gets through the shared routes, or null for the full view. */
export async function freeProtectionView(request: Request, organisationId: string | null | undefined): Promise<FreeProtectionView | null> {
	try {
		const impl = await hosted();
		return impl && organisationId ? await impl.freeProtectionView(request, organisationId) : null;
	} catch {
		return null;
	}
}

/**
 * A 402 with an upgrade when the request is on the narrower view and `app`
 * would be one more protected app than the plan includes; else null.
 */
export async function refuseUnprotectedApp(request: Request, organisationId: string | null | undefined, app: string): Promise<Response | null> {
	try {
		const impl = await hosted();
		return impl && organisationId ? await impl.refuseUnprotectedApp(request, organisationId, app) : null;
	} catch {
		return null;
	}
}

/**
 * The cap on stored WAF and RASP events for one environment's ingest, or null
 * when nothing is capped there (not hosted, the Security module held, no cap).
 * The gate answers how many of a batch's events may be stored; the caller
 * drops the rest and still answers the sender with success, so nothing
 * retries and nothing upstream changes.
 */
export async function protectionEventGate(databaseConfigId: string): Promise<ProtectionEventGate | null> {
	try {
		const impl = await hosted();
		const gate = impl ? await impl.protectionEventGate(databaseConfigId) : null;
		if (!gate) return null;
		return async (count) => {
			try {
				return await gate(count);
			} catch {
				return count;
			}
		};
	} catch {
		return null;
	}
}

/** Days RASP rows written to this environment are kept on the free tool; null: the environment's own periods apply. */
export async function protectionRetentionDays(databaseConfigId: string): Promise<number | null> {
	try {
		const impl = await hosted();
		return impl ? await impl.protectionRetentionDays(databaseConfigId) : null;
	} catch {
		return null;
	}
}
