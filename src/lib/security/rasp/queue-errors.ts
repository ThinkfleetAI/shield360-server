import { PolicyError } from "@/lib/platform/sequence-policies/scope";
import { consoleLog } from "@/utils/log";

// SHIELD: RASP decision queue — an error as its response. A scope refusal
// keeps its status and words; anything else is logged by name only and
// answered with `fallback`, never the error's own text.

const NO_STORE = { "Cache-Control": "private, no-store" };

export function raspQueueError(err: unknown, fallback: string): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`RASP decision queue request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: fallback }, { status: 500, headers: NO_STORE });
}

/** Prisma's "could not serialize" (a concurrent change to the same rows). */
export const isSerializationFailure = (err: unknown): boolean => !!err && typeof err === "object" && (err as { code?: unknown }).code === "P2034";
