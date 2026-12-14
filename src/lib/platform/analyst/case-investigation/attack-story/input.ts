import { RESPONSE_DEFAULTS, RESPONSE_LIMITS } from "@/lib/platform/response-rules/shared";
import { STORY_ACTIONS, STORY_STEP_ID, STORY_WINDOW_HOURS, type StoryAction } from "./types";

// SHIELD: AI attack story — request bodies, checked. Pure: the routes and
// their tests use it without the stores behind them.

/** Hours either side of the case from a request, or the fallback; null when malformed. */
export function parseWindowHours(raw: unknown): number | null {
	if (raw === undefined || raw === null) return STORY_WINDOW_HOURS.fallback;
	if (typeof raw !== "number" || !Number.isInteger(raw) || raw < STORY_WINDOW_HOURS.min || raw > STORY_WINDOW_HOURS.max) return null;
	return raw;
}

export type StoryActInput = { stepId: string; action: StoryAction; ttlMinutes: number };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The body of a step action, every field checked; the first bad field when malformed. */
export function parseStoryAct(body: unknown): StoryActInput | { field: string } {
	if (!isObject(body)) return { field: "body" };
	if (typeof body.stepId !== "string" || !STORY_STEP_ID.test(body.stepId)) return { field: "stepId" };
	if (typeof body.action !== "string" || !(STORY_ACTIONS as readonly string[]).includes(body.action)) return { field: "action" };
	const ttl = body.ttlMinutes === undefined ? RESPONSE_DEFAULTS.blockTtlMinutes : body.ttlMinutes;
	if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < RESPONSE_LIMITS.minTtlMinutes || ttl > RESPONSE_LIMITS.maxTtlMinutes) return { field: "ttlMinutes" };
	return { stepId: body.stepId, action: body.action as StoryAction, ttlMinutes: ttl };
}

