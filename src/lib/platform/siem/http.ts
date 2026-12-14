import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { resolveSiemContext, type SiemContext } from "@/lib/platform/siem/store";

// Small pieces the SIEM API routes share: the caller's context, safe JSON
// parsing, and plain error answers. Errors are logged by name only; a request
// body or a vendor response can carry a credential.

export const json = (data: unknown, status = 200) => Response.json({ data }, { status });
export const fail = (err: string, status: number) => Response.json({ err }, { status });

/** The request body as an object, or a 400 answer. */
export async function readBody(request: Request): Promise<[Response | null, Record<string, unknown>]> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return [fail(getMessage().SIEM_ERROR_INVALID_JSON, 400), {}];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) return [fail(getMessage().SIEM_ERROR_INVALID_BODY, 400), {}];
	return [null, body as Record<string, unknown>];
}

export async function siemContextOr403(request: Request): Promise<[Response | null, SiemContext | null]> {
	const ctx = await resolveSiemContext(request).catch(() => null);
	if (!ctx) return [fail(getMessage().SIEM_ERROR_NO_ORGANISATION, 403), null];
	return [null, ctx];
}

export function serverError(action: string, err: unknown): Response {
	consoleLog(`SIEM ${action} failed: ${err instanceof Error ? err.name : "error"}`);
	return fail(getMessage().SIEM_ERROR_SERVER, 500);
}
