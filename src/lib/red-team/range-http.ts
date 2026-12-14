import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { redTeamContext, type RedTeamContext } from "./context";
import { errorResponse, NO_STORE } from "./http";
import { AttackRangeError, assertRange } from "./range";
import { RedTeamError } from "./store";

// SHIELD: attack range — shared plumbing for /api/red-team/range/*: the
// caller's environment, refused unless it is a range environment, and the
// errors as JSON.

export async function rangeContext(request: Request): Promise<{ c: RedTeamContext } | { denied: Response }> {
	const c = await redTeamContext(request);
	if (c.denied) return { denied: c.denied };
	try {
		assertRange(c);
	} catch (err) {
		return { denied: rangeErrorResponse(err) };
	}
	return { c };
}

export function rangeErrorResponse(error: unknown): Response {
	const m = getMessage();
	if (error instanceof AttackRangeError) return Response.json({ err: m.RT_RANGE_ERRORS[error.code], code: error.code }, { status: error.status, headers: NO_STORE });
	if (error instanceof RedTeamError) return errorResponse(error);
	consoleLog(`Attack range request failed: ${error instanceof Error ? error.name : "error"}`);
	return Response.json({ err: m.OPERATION_FAILED }, { status: 500, headers: NO_STORE });
}

export const rangeInvalid = () => Response.json({ err: getMessage().RT_RANGE_INVALID, code: "invalid" }, { status: 400, headers: NO_STORE });
