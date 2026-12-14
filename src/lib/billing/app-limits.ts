import { isCloudEdition } from "@/lib/edition";

// SHIELD: app limits (SaaS) — the neutral extension point the ingest route,
// Settings → Billing and the applications list call around the hosted plan's
// production apps. Only the hosted SaaS has the limit (lib/base316/
// app-limits.ts); everywhere else — the community edition, a self-hosted
// enterprise install, whose licence only warns about apps — every gate is
// absent and every view null, without loading any billing code.
//
// Never throws: when the plan or the counts cannot be read, nothing is
// refused (fail open), as for fair use (fair-use.ts).

/** The code an SDK sees when its application is refused. */
export const APP_LIMIT_REACHED_CODE = "app_limit_reached";

/** What a gate did to one trace export. */
export type AppGateResult = {
	/** Names of the applications whose AI spans were refused. */
	refusedApps: string[];
	/** Spans taken out of the export. */
	dropped: number;
	/** Spans left in it. */
	kept: number;
	/** The plan's production apps; null when unlimited. */
	limit: number | null;
	/** Production apps counted this month. */
	used: number;
};

export type AppTraceGate = (request: Record<string, unknown>) => Promise<AppGateResult>;

/** Settings → Billing's view of the apps the plan allows this month. Null outside the hosted SaaS. */
export type AppLimitsView = {
	month: string;
	limit: number | null;
	used: number;
	tier: "free" | "team" | "business" | null;
	/** Whether the plan can buy app add-ons (a paid tier); otherwise the way up is an upgrade. */
	addOnsAvailable: boolean;
	apps: { name: string; source: "ingest" | "meter"; admittedAt: string }[];
	refused: { name: string; refusedSpans: number; firstRefusedAt: string; lastRefusedAt: string }[];
};

async function hosted() {
	if (!isCloudEdition()) return null;
	return import("@/lib/base316/app-limits");
}

/**
 * The gate for trace exports into this environment, or null when nothing can
 * be refused there. The gate takes the refused applications' AI spans out of
 * a decoded export in place and says what it did.
 */
export async function appTraceGate(database: { id: string; projectId: string | null; environment?: string | null }): Promise<AppTraceGate | null> {
	try {
		const impl = await hosted();
		const gate = impl ? await impl.appLimitGate(database) : null;
		if (!gate) return null;
		return async (request) => {
			try {
				return await gate.apply(request);
			} catch {
				return { refusedApps: [], dropped: 0, kept: 0, limit: null, used: 0 };
			}
		};
	} catch {
		return null;
	}
}

/** The apps the plan allows this month, counted and refused. */
export async function appLimitsView(organisationId: string): Promise<AppLimitsView | null> {
	const impl = await hosted();
	return impl ? impl.appLimitsView(organisationId) : null;
}

/**
 * The refusal of a whole export (every span in it was a refused app's): 402
 * with `code: app_limit_reached`, the apps and the plan's count. An OTLP
 * exporter treats it as permanent and drops the batch — retrying cannot help
 * until the plan grows or the month turns.
 */
export function appLimitResponse(result: AppGateResult, message: string): Response {
	return Response.json(
		{
			err: message,
			error: message,
			code: APP_LIMIT_REACHED_CODE,
			limit: "production_apps",
			allowed: result.limit,
			used: result.used,
			apps: result.refusedApps,
			refusedSpans: result.dropped,
			upgrade: true,
		},
		{ status: 402, headers: { "Cache-Control": "no-store" } }
	);
}

/** Thrown from inside the decode step when nothing in the export is left to write. */
export class AppLimitRefusal extends Error {
	constructor(readonly result: AppGateResult) {
		super(APP_LIMIT_REACHED_CODE);
		this.name = "AppLimitRefusal";
	}
}
