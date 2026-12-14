import { createHash } from "node:crypto";

import { base316Config, usesBase316 } from "@/lib/base316/config";
import { isCloudEdition } from "@/lib/edition";
import prisma from "@/lib/prisma";

// Metering what Rex costs, per customer.
//
// In the cloud edition every customer's Rex runs through the platform's
// gateway on the platform's key, so the tokens are the platform's bill and
// have to be charged back. Each call is sent to Base316 as a usage event
// against the organisation's customer record, keyed so a retry never counts
// twice. Base316's meters do the summing; this only reports.
//
// An installed deployment brings its own key and its own bill, so metering is
// off there unless it is switched on — an enterprise that runs Base316 too
// can point the same event at it. The switch is SHIELD360_REX_METERING:
// "base316" or "none"; unset means base316 in the cloud and none elsewhere.
//
// Metering never fails a request. A usage event that cannot be delivered is
// logged and dropped; Rex still answers. Losing a meter event is a billing
// error to chase; refusing a customer's question because a billing service
// blinked would be a product error, and the worse one.

export type MeteringMode = "base316" | "none";

/** What is being metered: the surface that spent the tokens. */
export type MeteredFeature =
	| "rex.chat"
	| "rex.trace_analysis"
	| "rex.prompt_improve"
	| "rex.title"
	// SHIELD: the AI analyst's runs, metered like Rex's.
	| "analyst.investigation"
	| "analyst.auditor"
	| "analyst.cost"
	// SHIELD: the analyst's story narratives and drift explanations.
	| "analyst.story"
	| "analyst.drift"
	| "analyst.policy"
	| "analyst.classification"
	| "analyst.narrative"
	// SHIELD: "Explain these logs" in the log explorer.
	| "analyst.logs"
	// SHIELD: natural-language alert rules and dashboards (drafts only).
	| "analyst.builder"
	// SHIELD: response rules — the AI judge of a tripped rule.
	| "analyst.response"
	// SHIELD: migration — Datadog and Grafana queries the rules could not map.
	| "analyst.migration"
	// SHIELD: email safety — the AI assist's explanation of a suspicious email.
	| "analyst.email"
	// SHIELD: Investigate an issue — a person's question investigated across the project's data.
	| "analyst.issue";

export type ChatUsage = {
	organisationId: string;
	feature: MeteredFeature;
	provider: string;
	model: string;
	promptTokens: number;
	completionTokens: number;
	costUsd: number;
	/** What makes this call one call: a message id, a run id. */
	idempotencyKey: string;
	occurredAt?: Date;
};

/** The event name Base316 meters are defined against. */
export const REX_USAGE_EVENT = "rex.usage";

const TIMEOUT_MS = 5_000;

export function meteringMode(env: Record<string, string | undefined> = process.env): MeteringMode {
	const configured = env.SHIELD360_REX_METERING?.trim().toLowerCase();
	if (configured === "base316" || configured === "none") return configured;
	return isCloudEdition() && usesBase316() ? "base316" : "none";
}

/** Base316 idempotency keys are capped; a hash keeps ours short and opaque. */
export function usageIdempotencyKey(feature: MeteredFeature, key: string): string {
	return `${feature}:${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

/**
 * The organisation a data source belongs to, for callers that only hold a
 * database config id (the trace analysis, the cron-driven surfaces).
 */
export async function organisationIdForDatabaseConfig(databaseConfigId: string): Promise<string | null> {
	const config = await prisma.databaseConfig.findUnique({
		where: { id: databaseConfigId },
		select: { project: { select: { organisationId: true } } },
	});
	return config?.project?.organisationId ?? null;
}

async function sendToBase316(usage: ChatUsage): Promise<boolean> {
	const { apiUrl, secretKey } = base316Config();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		const response = await fetch(`${apiUrl}/v1/events`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${secretKey}`,
			},
			body: JSON.stringify({
				externalId: usage.organisationId,
				event: REX_USAGE_EVENT,
				idempotencyKey: usageIdempotencyKey(usage.feature, usage.idempotencyKey),
				occurredAt: (usage.occurredAt ?? new Date()).toISOString(),
				payload: {
					feature: usage.feature,
					provider: usage.provider,
					model: usage.model,
					promptTokens: usage.promptTokens,
					completionTokens: usage.completionTokens,
					totalTokens: usage.promptTokens + usage.completionTokens,
					costUsd: usage.costUsd,
				},
			}),
			signal: controller.signal,
		});
		if (!response.ok) {
			console.error(
				`[rex-metering] Base316 refused a usage event for organization ${usage.organisationId}: HTTP ${response.status}`
			);
			return false;
		}
		return true;
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		console.error(`[rex-metering] usage event for organization ${usage.organisationId} not delivered: ${why}`);
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Report one call's usage. Resolves to whether it was delivered; never
 * throws, never blocks the answer it describes.
 */
export async function meterChatUsage(usage: ChatUsage): Promise<boolean> {
	if (meteringMode() !== "base316") return false;
	if (!usage.organisationId) return false;
	if (usage.promptTokens + usage.completionTokens <= 0) return false;
	return sendToBase316(usage);
}
