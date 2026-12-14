import { createHmac, randomUUID } from "crypto";
import { dataCollector } from "@/lib/platform/common";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { contentPolicyFor, type ContentPolicy } from "@/lib/platform/retention/store";
import { cleanFreeText } from "@/lib/platform/retention/events";
import { maskPersonalData, maskText } from "@/lib/platform/retention/sensitive";
import { FEEDBACK_LIMITS, FEEDBACK_TABLE, type FeedbackInput } from "./model";

// SHIELD: user feedback — what is kept of a rating, and writing it.
//
// Feedback lives in ClickHouse beside the evaluations (shield360_evaluation),
// in the tenant's own database: it is per-trace telemetry, joined to spans by
// trace id for the release and flag-variant views, and it ages out with a TTL
// like the rest of the telemetry. The tenant column is written from the API
// key, never from the request.
//
// Data minimisation (the organisation's Data retention setting):
//   - the score, ids, application and release are metadata and always kept;
//   - the comment is an end user's free text: kept only when the setting
//     stores free text, then with secrets tokenised and (with maskPii)
//     personal data masked; otherwise not kept, and the row says it was
//     withheld;
//   - the end user and their tenant are kept only as a keyed hash under the
//     organisation's own key (never the identifier, never an unkeyed hash);
//     with no organisation key, not at all;
//   - metadata values always have secrets tokenised and personal data masked.

export type FeedbackRow = {
	database_config_id: string;
	feedback_id: string;
	trace_id: string;
	span_id: string;
	created_at: string;
	score: number;
	scale: string;
	normalised: number;
	comment: string;
	comment_withheld: number;
	user_hash: string;
	tenant_hash: string;
	service_name: string;
	service_version: string;
	metadata: Record<string, string>;
};

export type FeedbackDeps = {
	policyFor: (tenantId: string) => Promise<ContentPolicy>;
	hashKeyFor: (organisationId: string) => Promise<string>;
	now: () => Date;
	newId: () => string;
};

const liveDeps: FeedbackDeps = {
	policyFor: (tenantId) => contentPolicyFor(tenantId),
	hashKeyFor: async (organisationId) => {
		const { getAccountHashKey } = await import("@/lib/platform/ai-accounts/settings");
		return getAccountHashKey(organisationId);
	},
	now: () => new Date(),
	newId: () => randomUUID(),
};

/** The keyed hash an end user or tenant is kept as; "" without a key or a value. */
export function feedbackIdentityHash(key: string, kind: "user" | "tenant", value: string): string {
	if (!key || !value) return "";
	return createHmac("sha256", key).update(`feedback:${kind}:${value}`, "utf8").digest("hex").slice(0, 32);
}

/** ClickHouse DateTime64(3) text, UTC. */
const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

/** The row kept for one piece of feedback, under the tenant's policy. */
export async function feedbackRow(tenantId: string, input: FeedbackInput, deps: FeedbackDeps = liveDeps): Promise<FeedbackRow> {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing to record feedback without a tenant.");
	const policy = await deps.policyFor(tenantId);
	const settings = policy.settings;
	const credentials = policy.credentials;

	let hashKey = "";
	if ((input.userId || input.tenantId) && policy.organisationId) {
		hashKey = await deps.hashKeyFor(policy.organisationId).catch(() => "");
	}

	const keepComment = !!input.comment && settings.storeFreeText;
	const metadata: Record<string, string> = {};
	for (const [key, value] of Object.entries(input.metadata)) {
		metadata[key] = maskPersonalData(maskText(value, credentials?.fingerprintKey), credentials?.fingerprintKey).slice(0, FEEDBACK_LIMITS.metadataValue);
	}

	return {
		database_config_id: tenantId,
		feedback_id: input.feedbackId || deps.newId(),
		trace_id: input.traceId,
		span_id: input.spanId,
		created_at: chTime(deps.now()),
		score: input.score,
		scale: input.scale,
		normalised: input.normalised,
		comment: keepComment ? cleanFreeText(input.comment, settings, FEEDBACK_LIMITS.comment, credentials) : "",
		comment_withheld: input.comment && !keepComment ? 1 : 0,
		user_hash: feedbackIdentityHash(hashKey, "user", input.userId),
		tenant_hash: feedbackIdentityHash(hashKey, "tenant", input.tenantId),
		service_name: input.app,
		service_version: input.release,
		metadata,
	};
}

/** Writes one piece of feedback into the tenant's database. Throws when it could not be written. */
export async function recordFeedback(tenantId: string, input: FeedbackInput, deps: FeedbackDeps = liveDeps): Promise<{ id: string; commentKept: boolean }> {
	const row = await feedbackRow(tenantId, input, deps);
	const { err } = await dataCollector({ table: FEEDBACK_TABLE, values: [row], format: "JSONEachRow" }, "insert", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "Feedback could not be written.");
	return { id: row.feedback_id, commentKept: !!row.comment };
}
