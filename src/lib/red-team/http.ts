import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { redTeamContext, type RedTeamContext } from "./context";
import { RedTeamError, isId } from "./store";

// SHIELD: red team — shared plumbing for the routes.

export const NO_STORE = { "Cache-Control": "no-store" };

/** The body as an object, or a 400 for malformed JSON or anything but an object. */
export async function readBody(request: Request): Promise<{ body: Record<string, unknown> } | { error: Response }> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return { error: Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE }) };
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return { error: Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE }) };
	return { body: body as Record<string, unknown> };
}

export function errorResponse(error: unknown): Response {
	const m = getMessage();
	if (error instanceof RedTeamError) {
		const err = error.code === "scope_invalid" && error.detail ? m.RT_SCOPE_INVALID(error.detail) : (m.RT_ERRORS[error.code] ?? m.OPERATION_FAILED);
		return Response.json({ err, code: error.code, ...(error.detail ? { problem: error.detail } : {}) }, { status: error.status, headers: NO_STORE });
	}
	consoleLog(`Red team request failed: ${error instanceof Error ? error.name : "error"}`);
	return Response.json({ err: m.OPERATION_FAILED }, { status: 500, headers: NO_STORE });
}

export type IdParams = { params: { id: string } };

/** The caller's environment and a valid id from the path, or the response to send. */
export async function withRun(request: Request, context: IdParams): Promise<{ c: RedTeamContext; id: string } | { denied: Response }> {
	const id = context?.params?.id;
	if (!isId(id)) return { denied: Response.json({ err: getMessage().RT_ERRORS.not_found, code: "not_found" }, { status: 404, headers: NO_STORE }) };
	const c = await redTeamContext(request);
	if (c.denied) return { denied: c.denied };
	return { c, id };
}
