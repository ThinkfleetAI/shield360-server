import { NO_STORE } from "@/lib/platform/agent-authorization/route-context";
import { ModelKeyError } from "./keys";

// SHIELD: agent model keys — the library's refusals as responses; anything else is rethrown.
export function modelKeyError(error: unknown): Response {
	if (error instanceof ModelKeyError) return Response.json({ err: error.message }, { status: error.status, headers: NO_STORE });
	throw error;
}
