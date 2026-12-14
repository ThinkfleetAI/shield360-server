import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { usesBase316 } from "@/lib/base316/config";
import { planSnapshot } from "@/lib/base316/plan-record";
import { TELEMETRY_FAIR_USE, telemetryCeilingPercent, type PlanLimits } from "@/lib/base316/plans";
import type { FairUseDenial, FairUseView, PlatformAiSurface, PlatformAiUsage } from "@/lib/billing/fair-use";
import { consoleLog } from "@/utils/log";

// SHIELD: hosted fair use. What the hosted service pays for, counted per
// organisation and calendar month (UTC) in hosted_usage, and checked against
// the plan's allowances (plans.ts). Reached only through lib/billing/fair-use,
// and only where Base316 sells the plans.
//
//   platform AI    tokens the AI analyst and Rex spend on Shield360's own
//                  model. Recorded as they are spent; checked before a call.
//                  Exhausted: the analyst pauses (any cap an administrator
//                  set applies beneath this) and Rex refuses with 402, until the
//                  month turns, the plan grows, or the organisation adds its
//                  own provider key — usage on its own key is never counted.
//   assistant      Rex messages on Shield360's own model, against
//                  aiAssistantMessagesPerMonth.
//   telemetry      spans stored on Shield360's ClickHouse, counted hourly by
//                  the fair-use job (fair-use-meter.ts), never per request.
//                  Alerts at 90% and 100%; ingest answers 429 only above the
//                  hard ceiling (150% unless configured, never below 100%).
//
// Fails open: no plan record, Base316 unreachable or a database error means
// no limit, as plan limits do (limits.ts).

const PLATFORM_AI_WARN_PERCENT = 90;

export const usagePeriod = (now: Date) => `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
export const startOfNextUtcMonth = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
const secondsUntilNextMonth = (now: Date) => Math.max(1, Math.ceil((startOfNextUtcMonth(now).getTime() - now.getTime()) / 1000));

/** The plan's limits, or null when none apply (not hosted, the demo, no plan known). */
export async function fairUseLimits(organisationId: string): Promise<PlanLimits | null> {
	if (!usesBase316()) return null;
	// The demo organisation is everybody's, and Shield360's own.
	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisationId)) return null;
	const snapshot = await planSnapshot(organisationId);
	return snapshot?.limits ?? null;
}

const usageRow = (organisationId: string, period: string) =>
	prisma.hostedUsage.findUnique({ where: { organisationId_period: { organisationId, period } } });

const percentOf = (used: number, allowed: number) => (allowed > 0 ? (used / allowed) * 100 : used > 0 ? Infinity : 0);

/** The span count above which ingest is refused, for an allowance. */
export const telemetryCeiling = (allowed: number, env: Record<string, string | undefined> = process.env) =>
	Math.floor((allowed * telemetryCeilingPercent(env)) / 100);

// ------------------------------------------------------------- platform AI

export async function checkPlatformAi(organisationId: string, surface: PlatformAiSurface, now = new Date()): Promise<FairUseDenial | null> {
	const limits = await fairUseLimits(organisationId);
	if (!limits) return null;
	const tokensAllowed = limits.platformAiTokensPerMonth;
	const messagesAllowed = surface === "assistant" ? limits.aiAssistantMessagesPerMonth : null;
	if (tokensAllowed === null && messagesAllowed === null) return null;
	const row = await usageRow(organisationId, usagePeriod(now));
	const retryAfterSeconds = secondsUntilNextMonth(now);
	const tokens = Number(row?.platformAiTokens ?? 0);
	if (tokensAllowed !== null && tokens >= tokensAllowed) {
		return { allowance: "platform_ai_tokens", allowed: tokensAllowed, used: tokens, retryAfterSeconds };
	}
	const messages = row?.assistantMessages ?? 0;
	if (messagesAllowed !== null && messages >= messagesAllowed) {
		return { allowance: "assistant_messages", allowed: messagesAllowed, used: messages, retryAfterSeconds };
	}
	return null;
}

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

async function addUsage(organisationId: string, period: string, tokens: number, costUsd: number, messages: number) {
	const where = { organisationId_period: { organisationId, period } };
	const update = {
		platformAiTokens: { increment: BigInt(tokens) },
		platformAiCostUsd: { increment: costUsd },
		assistantMessages: { increment: messages },
	};
	try {
		return await prisma.hostedUsage.upsert({
			where,
			create: { organisationId, period, platformAiTokens: BigInt(tokens), platformAiCostUsd: costUsd, assistantMessages: messages },
			update,
		});
	} catch (err) {
		// Two first calls of the month at once: the other created the row.
		if (!isUniqueViolation(err)) throw err;
		return prisma.hostedUsage.update({ where, data: update });
	}
}

/** Claims a once-a-month alert: true for exactly one caller. */
async function claim(id: string, column: "aiWarnedAt" | "aiReachedAt" | "telemetryWarnedAt" | "telemetryReachedAt" | "telemetryCeilingAt", now: Date) {
	const { count } = await prisma.hostedUsage.updateMany({ where: { id, [column]: null }, data: { [column]: now } });
	return count === 1;
}

const whole = (value: number) => Math.round(value).toLocaleString("en-US");

export async function recordPlatformAi(
	organisationId: string,
	usage: PlatformAiUsage,
	now = new Date(),
	emit: typeof emitAlertEvent = emitAlertEvent
): Promise<void> {
	if (!usesBase316()) return;
	const tokens = Math.max(0, Math.trunc(Number(usage.tokens) || 0));
	const costUsd = Math.max(0, Number(usage.costUsd) || 0);
	const messages = Math.max(0, Math.trunc(Number(usage.assistantMessages) || 0));
	if (!tokens && !costUsd && !messages) return;
	try {
		const period = usagePeriod(now);
		const row = await addUsage(organisationId, period, tokens, costUsd, messages);
		if (!tokens) return;
		const limits = await fairUseLimits(organisationId);
		const allowed = limits?.platformAiTokensPerMonth ?? null;
		if (allowed === null) return;
		const used = Number(row.platformAiTokens);
		const percent = percentOf(used, allowed);
		const m = getMessage();
		if (percent >= 100 && !row.aiReachedAt && (await claim(row.id, "aiReachedAt", now))) {
			await claim(row.id, "aiWarnedAt", now);
			await emit({
				organisationId,
				kind: "fair_use.platform_ai_reached",
				severity: "warning",
				title: m.FAIR_USE_AI_REACHED_TITLE,
				body: m.FAIR_USE_AI_REACHED_BODY(whole(used), whole(allowed)),
				link: "/settings/billing",
				dedupeKey: `fair_use:platform_ai:${period}:reached`,
				attributes: { period, used, allowed },
			});
		} else if (percent >= PLATFORM_AI_WARN_PERCENT && percent < 100 && !row.aiWarnedAt && (await claim(row.id, "aiWarnedAt", now))) {
			await emit({
				organisationId,
				kind: "fair_use.platform_ai_threshold",
				severity: "info",
				title: m.FAIR_USE_AI_WARNED_TITLE(PLATFORM_AI_WARN_PERCENT),
				body: m.FAIR_USE_AI_WARNED_BODY(whole(used), whole(allowed)),
				link: "/settings/billing",
				dedupeKey: `fair_use:platform_ai:${period}:warned`,
				attributes: { period, used, allowed },
			});
		}
	} catch (err) {
		consoleLog(`Hosted fair use: platform AI usage for ${organisationId} not recorded: ${err instanceof Error ? err.name : "error"}`);
	}
}

// --------------------------------------------------------------- telemetry

const CACHE_MS = 60_000;
const ORGANISATION_CACHE_MS = 5 * 60_000;
const organisationOfProject = new Map<string, { organisationId: string | null; at: number }>();
const telemetryDecision = new Map<string, { denial: FairUseDenial | null; at: number }>();

/** The organisation a project belongs to, cached for five minutes. SHIELD: app limits read it too. */
export async function organisationIdOf(projectId: string): Promise<string | null> {
	const hit = organisationOfProject.get(projectId);
	if (hit && Date.now() - hit.at < ORGANISATION_CACHE_MS) return hit.organisationId;
	const project = await prisma.project.findUnique({ where: { id: projectId }, select: { organisationId: true } });
	const organisationId = project?.organisationId ?? null;
	organisationOfProject.set(projectId, { organisationId, at: Date.now() });
	return organisationId;
}

/** The decision for an organisation's telemetry this month, from the last hourly count. */
export async function telemetryDenial(organisationId: string, now = new Date()): Promise<FairUseDenial | null> {
	// SHIELD: four-pillar billing — a paid plan is never refused for plan
	// reasons: usage above the allowance is billed. Free keeps the ceiling
	// (its hard cap drops at 100% first, lib/base316/plan-caps.ts).
	if (!usesBase316()) return null;
	const snapshot = await planSnapshot(organisationId);
	if (snapshot?.effectivePlan !== "personal") return null;
	const limits = await fairUseLimits(organisationId);
	const allowed = limits?.telemetrySpansPerMonth ?? null;
	if (allowed === null) return null;
	const row = await usageRow(organisationId, usagePeriod(now));
	const used = Number(row?.telemetrySpans ?? 0);
	if (used <= telemetryCeiling(allowed)) return null;
	return {
		allowance: "telemetry_spans",
		allowed,
		used,
		retryAfterSeconds: Math.min(TELEMETRY_FAIR_USE.retryAfterSeconds, secondsUntilNextMonth(now)),
	};
}

/** Per request on the ingest path: two cached lookups, one indexed read a minute per organisation. */
export async function checkTelemetry(database: { id: string; projectId: string | null }, now = new Date()): Promise<FairUseDenial | null> {
	if (!usesBase316() || !database.projectId) return null;
	const organisationId = await organisationIdOf(database.projectId);
	if (!organisationId) return null;
	const key = `${organisationId}:${usagePeriod(now)}`;
	const hit = telemetryDecision.get(key);
	if (hit && Date.now() - hit.at < CACHE_MS) return hit.denial;
	const denial = await telemetryDenial(organisationId, now);
	telemetryDecision.set(key, { denial, at: Date.now() });
	return denial;
}

/** Test hook. */
export function resetFairUseState() {
	organisationOfProject.clear();
	telemetryDecision.clear();
}

// -------------------------------------------------------------------- view

export async function fairUseView(organisationId: string, now = new Date()): Promise<FairUseView | null> {
	if (!usesBase316()) return null;
	const period = usagePeriod(now);
	const [limits, row] = await Promise.all([fairUseLimits(organisationId), usageRow(organisationId, period)]);
	const spans = Number(row?.telemetrySpans ?? 0);
	const spansAllowed = limits?.telemetrySpansPerMonth ?? null;
	const ceiling = spansAllowed === null ? null : telemetryCeiling(spansAllowed);
	const percent = spansAllowed === null ? 0 : percentOf(spans, spansAllowed);
	const state =
		ceiling !== null && spans > ceiling ? "refused" : percent >= 100 ? "reached" : percent >= TELEMETRY_FAIR_USE.warnAtPercent ? "warning" : "ok";
	return {
		period,
		resetsAt: startOfNextUtcMonth(now).toISOString(),
		platformAiTokens: { used: Number(row?.platformAiTokens ?? 0), allowed: limits?.platformAiTokensPerMonth ?? null },
		assistantMessages: { used: row?.assistantMessages ?? 0, allowed: limits?.aiAssistantMessagesPerMonth ?? null },
		telemetrySpans: {
			used: spans,
			allowed: spansAllowed,
			ceiling,
			countedAt: row?.telemetryCountedAt ? row.telemetryCountedAt.toISOString() : null,
			state,
		},
	};
}
