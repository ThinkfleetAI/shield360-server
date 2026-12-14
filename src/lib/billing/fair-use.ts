import { isCloudEdition } from "@/lib/edition";

// Hosted fair use: the neutral extension point shared code calls around what
// the hosted service pays for — AI on Shield360's own model, and application
// telemetry stored on Shield360's ClickHouse.
//
// Only the hosted SaaS has allowances. Everywhere else — the community
// edition, a self-hosted enterprise install — every check answers "no limit"
// and every record is a no-op, without loading any billing code: an installed
// deployment pays for its own model and its own storage.
//
// A check never throws. When the plan or the usage cannot be read it answers
// "no limit" (fail open): refusing a customer because our own bookkeeping
// blinked would be the worse error.

/** What is counted: feature-agnostic keys, not plan names. */
export type FairUseAllowance = "platform_ai_tokens" | "assistant_messages" | "telemetry_spans";

/** Who is spending tokens on the platform model. */
export type PlatformAiSurface = "assistant" | "analyst";

export type FairUseDenial = {
	allowance: FairUseAllowance;
	/** What the plan includes this month. */
	allowed: number;
	/** What has been used this month. */
	used: number;
	/** Seconds until it is worth trying again. */
	retryAfterSeconds: number;
};

export type PlatformAiUsage = {
	tokens?: number;
	costUsd?: number;
	assistantMessages?: number;
};

export type FairUseMeter = { used: number; allowed: number | null };

/** What Settings → Billing shows. Null outside the hosted SaaS. */
export type FairUseView = {
	period: string;
	resetsAt: string;
	platformAiTokens: FairUseMeter;
	assistantMessages: FairUseMeter;
	telemetrySpans: FairUseMeter & {
		/** Above this, ingest is refused with 429. Null when unlimited. */
		ceiling: number | null;
		countedAt: string | null;
		state: "ok" | "warning" | "reached" | "refused";
	};
};

async function hosted() {
	if (!isCloudEdition()) return null;
	return import("@/lib/base316/fair-use");
}

/**
 * Whether one more call on Shield360's own model fits the organisation's plan
 * this month. Call it only when the call would run on the platform model, not
 * on the organisation's own provider key. Null means it may go ahead.
 */
export async function checkPlatformAiAllowance(organisationId: string, surface: PlatformAiSurface): Promise<FairUseDenial | null> {
	try {
		const impl = await hosted();
		return impl ? await impl.checkPlatformAi(organisationId, surface) : null;
	} catch {
		return null;
	}
}

/** Count usage on Shield360's own model. Never throws, never blocks. */
export async function recordPlatformAiUsage(organisationId: string, usage: PlatformAiUsage): Promise<void> {
	try {
		const impl = await hosted();
		if (impl) await impl.recordPlatformAi(organisationId, usage);
	} catch {
		// Bookkeeping, not the answer: a missed count is logged by the caller's metering.
	}
}

/**
 * Whether telemetry for this environment may be accepted. Null means yes; a
 * denial means the organisation is above its hard ceiling for the month.
 */
export async function checkTelemetryIngest(database: { id: string; projectId: string | null }): Promise<FairUseDenial | null> {
	try {
		const impl = await hosted();
		return impl ? await impl.checkTelemetry(database) : null;
	} catch {
		return null;
	}
}

/** Usage against the plan this month, for Settings → Billing. */
/**
 * SHIELD: ingest caps — the plan's monthly telemetry allowances, for the usage
 * meter. Null outside the hosted SaaS (no plan allowances), or when the plan
 * cannot be read. Never throws.
 */
export async function telemetryAllowances(organisationId: string): Promise<{ spansPerMonth: number | null; logGbPerMonth: number | null } | null> {
	try {
		const impl = await hosted();
		if (!impl) return null;
		const limits = await impl.fairUseLimits(organisationId);
		return limits ? { spansPerMonth: limits.telemetrySpansPerMonth ?? null, logGbPerMonth: limits.logGbPerMonth ?? null } : null;
	} catch {
		return null;
	}
}

export async function fairUseView(organisationId: string): Promise<FairUseView | null> {
	const impl = await hosted();
	return impl ? impl.fairUseView(organisationId) : null;
}

/**
 * The response for a denial. AI allowances answer 402 with the upgrade
 * prompt, as plan limits do (lib/billing/limits.ts); telemetry answers 429
 * with Retry-After, which OTLP exporters honour by holding the batch and
 * retrying, so nothing is dropped silently.
 */
export function fairUseResponse(denial: FairUseDenial, message: string): Response {
	const body = { err: message, error: message, limit: denial.allowance, allowed: denial.allowed, used: denial.used };
	if (denial.allowance === "telemetry_spans") {
		return Response.json(body, { status: 429, headers: { "Retry-After": String(denial.retryAfterSeconds) } });
	}
	return Response.json({ ...body, upgrade: true, ownKey: true }, { status: 402 });
}
