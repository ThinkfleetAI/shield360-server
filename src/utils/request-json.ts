export type JsonParseResult<T = Record<string, unknown>> =
	| { ok: true; data: T }
	| { ok: false; response: Response };

export async function parseJsonBody<T = Record<string, unknown>>(
	request: Request,
	message: string
): Promise<JsonParseResult<T>> {
	try {
		return { ok: true, data: (await request.json()) as T };
	} catch {
		return {
			ok: false,
			response: Response.json({ err: message }, { status: 400 }),
		};
	}
}
