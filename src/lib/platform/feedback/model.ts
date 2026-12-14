// SHIELD: user feedback — what an application sends about one of its traces.
//
// Pure: parsing and validation. A rating is a thumbs score (1 or -1) or a
// star score (1 to 5), stored as given and on a common 0–1 scale
// (`normalised`: thumbs up 1, thumbs down 0; stars (s − 1) / 4), so the two
// kinds average together. Everything else is optional and bounded. What of it
// is kept is decided by store.ts under the organisation's data retention.

export const FEEDBACK_TABLE = "shield360_feedback";

export const FEEDBACK_LIMITS = {
	bodyBytes: 16 * 1024,
	comment: 2000,
	identifier: 256,
	metadataKeys: 20,
	metadataKey: 64,
	metadataValue: 256,
	appName: 256,
	release: 256,
	feedbackId: 128,
} as const;

export type FeedbackScale = "thumbs" | "stars";

export type FeedbackInput = {
	traceId: string;
	spanId: string;
	score: number;
	scale: FeedbackScale;
	normalised: number;
	comment: string;
	userId: string;
	tenantId: string;
	metadata: Record<string, string>;
	app: string;
	release: string;
	feedbackId: string;
};

export type FeedbackParse = { ok: true; value: FeedbackInput } | { ok: false; field: string };

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const ZERO_TRACE = "0".repeat(32);
const ZERO_SPAN = "0".repeat(16);
const METADATA_KEY = /^[A-Za-z0-9_.:-]{1,64}$/;
const FEEDBACK_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

/** Text with control characters taken out, trimmed and bounded; "" when absent. */
function text(value: unknown, max: number): string | null {
	if (value === undefined || value === null) return "";
	if (typeof value !== "string" && typeof value !== "number") return null;
	return String(value).replace(CONTROL, " ").trim().slice(0, max);
}

/** The 0–1 form of a score. */
export function normaliseScore(score: number, scale: FeedbackScale): number {
	return scale === "thumbs" ? (score > 0 ? 1 : 0) : (score - 1) / 4;
}

/** Thumbs (1, -1) or stars (1–5). An explicit scale settles 1, which is both. */
function scaleOf(score: unknown, scale: unknown): FeedbackScale | null {
	if (typeof score !== "number" || !Number.isInteger(score)) return null;
	if (scale === "thumbs") return score === 1 || score === -1 ? "thumbs" : null;
	if (scale === "stars") return score >= 1 && score <= 5 ? "stars" : null;
	if (scale !== undefined && scale !== null) return null;
	if (score === -1) return "thumbs";
	if (score === 1) return "thumbs";
	return score >= 2 && score <= 5 ? "stars" : null;
}

export function parseFeedback(body: unknown): FeedbackParse {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const raw = body as Record<string, unknown>;

	const traceId = typeof raw.traceId === "string" ? raw.traceId.trim().toLowerCase() : "";
	if (!TRACE_ID.test(traceId) || traceId === ZERO_TRACE) return { ok: false, field: "traceId" };

	let spanId = "";
	if (raw.spanId !== undefined && raw.spanId !== null && raw.spanId !== "") {
		spanId = typeof raw.spanId === "string" ? raw.spanId.trim().toLowerCase() : "";
		if (!SPAN_ID.test(spanId) || spanId === ZERO_SPAN) return { ok: false, field: "spanId" };
	}

	const scale = scaleOf(raw.score, raw.scale);
	if (!scale) return { ok: false, field: "score" };
	const score = raw.score as number;

	const comment = text(raw.comment, FEEDBACK_LIMITS.comment);
	if (comment === null) return { ok: false, field: "comment" };
	const userId = text(raw.userId, FEEDBACK_LIMITS.identifier);
	if (userId === null) return { ok: false, field: "userId" };
	const tenantId = text(raw.tenantId, FEEDBACK_LIMITS.identifier);
	if (tenantId === null) return { ok: false, field: "tenantId" };
	const app = text(raw.app, FEEDBACK_LIMITS.appName);
	if (app === null) return { ok: false, field: "app" };
	const release = text(raw.release, FEEDBACK_LIMITS.release);
	if (release === null) return { ok: false, field: "release" };

	let feedbackId = "";
	if (raw.feedbackId !== undefined && raw.feedbackId !== null && raw.feedbackId !== "") {
		if (typeof raw.feedbackId !== "string" || !FEEDBACK_ID.test(raw.feedbackId)) return { ok: false, field: "feedbackId" };
		feedbackId = raw.feedbackId;
	}

	const metadata: Record<string, string> = {};
	if (raw.metadata !== undefined && raw.metadata !== null) {
		if (typeof raw.metadata !== "object" || Array.isArray(raw.metadata)) return { ok: false, field: "metadata" };
		const entries = Object.entries(raw.metadata as Record<string, unknown>);
		if (entries.length > FEEDBACK_LIMITS.metadataKeys) return { ok: false, field: "metadata" };
		for (const [key, value] of entries) {
			if (!METADATA_KEY.test(key)) return { ok: false, field: "metadata" };
			if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return { ok: false, field: "metadata" };
			metadata[key] = String(value).replace(CONTROL, " ").trim().slice(0, FEEDBACK_LIMITS.metadataValue);
		}
	}

	return {
		ok: true,
		value: {
			traceId,
			spanId,
			score,
			scale,
			normalised: normaliseScore(score, scale),
			comment,
			userId,
			tenantId,
			metadata,
			app,
			release,
			feedbackId,
		},
	};
}
