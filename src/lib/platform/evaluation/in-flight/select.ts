import type { InFlightSpan } from "@/lib/platform/retention/in-flight";
import { SUPPORTED_EVALUATION_OPERATIONS } from "@/constants/traces";
import {
	firstNonEmpty,
	PROMPT_ATTRIBUTE_KEYS,
	PROMPT_EVENT_KEY,
	RESPONSE_ATTRIBUTE_KEYS,
	RESPONSE_EVENT_KEY,
} from "@/lib/platform/evaluation/prompt-completion";
import { shouldAutoEvaluateSpan } from "@/lib/platform/evaluation/sampling";

// SHIELD: in-flight evaluation — which spans an evaluation applies to, by the
// same rules the scheduled evaluation uses on stored spans:
//
//   - the operation is one evaluations support (gen_ai.operation.name, today
//     "chat");
//   - there is a prompt or a response to judge, found under the same keys;
//   - the span falls inside the sample (the same hash of its span id, so a
//     span is in or out of the sample whichever path looks at it).
//
// Rule-engine matching does not decide whether a span is judged on either
// path; it chooses the context the judge is given, and that is resolved when
// the span is judged (run.ts), from the span's attributes.
//
// Content of a span none of this selects is never handed on.

export const OPERATION_ATTRIBUTE = "gen_ai.operation.name";

/** Each prompt and response is cut to this many characters before it is buffered. */
export const MAX_CONTENT_CHARS = 16_000;

export type InFlightCandidate = {
	traceId: string;
	spanId: string;
	name: string;
	kind: string;
	statusCode: string;
	startTime: string;
	serviceName: string;
	attributes: Record<string, string>;
	resourceAttributes: Record<string, string>;
	prompt: string;
	response: string;
};

/** The part of a candidate that holds no content: what is recorded about it. */
export type InFlightRef = Pick<InFlightCandidate, "traceId" | "spanId" | "startTime" | "serviceName">;

export const refOf = (c: InFlightRef): InFlightRef => ({ traceId: c.traceId, spanId: c.spanId, startTime: c.startTime, serviceName: c.serviceName });

const isSupported = (span: InFlightSpan) => (SUPPORTED_EVALUATION_OPERATIONS as readonly string[]).includes(span.attributes[OPERATION_ATTRIBUTE] || "");

/** The prompt and response on a span, attributes first and span events after, as the stored path reads them. */
export function promptAndResponse(span: InFlightSpan): { prompt: string; response: string } {
	const attrs: Record<string, string> = {};
	const events: Record<string, string> = {};
	for (const piece of span.content) {
		const into = piece.location === "event" ? events : attrs;
		if (!(piece.key in into)) into[piece.key] = piece.text;
	}
	return {
		prompt: firstNonEmpty(attrs, PROMPT_ATTRIBUTE_KEYS) || firstNonEmpty(events, [PROMPT_EVENT_KEY]),
		response: firstNonEmpty(attrs, RESPONSE_ATTRIBUTE_KEYS) || firstNonEmpty(events, [RESPONSE_EVENT_KEY]),
	};
}

export type Selection = { evaluate: InFlightCandidate[]; skipped: InFlightRef[] };

/** Splits the spans of one request into those to judge and those sampled out; the rest are not mentioned. */
export function selectSpans(spans: InFlightSpan[] | undefined, sampleRate: number): Selection {
	const out: Selection = { evaluate: [], skipped: [] };
	for (const span of spans || []) {
		if (!span.spanId || !isSupported(span)) continue;
		const { prompt, response } = promptAndResponse(span);
		if (!prompt.trim() && !response.trim()) continue;
		const serviceName = span.resourceAttributes["service.name"] || "";
		if (!shouldAutoEvaluateSpan(span.spanId, sampleRate)) {
			out.skipped.push({ traceId: span.traceId, spanId: span.spanId, startTime: span.startTime, serviceName });
			continue;
		}
		out.evaluate.push({
			traceId: span.traceId,
			spanId: span.spanId,
			name: span.name,
			kind: span.kind,
			statusCode: span.statusCode,
			startTime: span.startTime,
			serviceName,
			attributes: span.attributes,
			resourceAttributes: span.resourceAttributes,
			prompt: prompt.slice(0, MAX_CONTENT_CHARS),
			response: response.slice(0, MAX_CONTENT_CHARS),
		});
	}
	return out;
}
