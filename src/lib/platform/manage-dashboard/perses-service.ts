import getMessage from "@/constants/messages";
import { importBoardLayout } from "./board";
import { PERSES_MAX_BYTES, previewPerses } from "./perses";

// SHIELD: dashboards as code — the Perses routes' work. The board is created
// through importBoardLayout, the native import, so it lands in the caller's
// current data source with fresh ids, exactly as a Shield360 export would.

const NO_STORE = { "Cache-Control": "private, no-store" };

/** The request body as text, or a 400. */
export async function readPersesBody(request: Request): Promise<[Response | null, string]> {
	const m = getMessage();
	let text: string;
	try {
		text = await request.text();
	} catch {
		return [Response.json({ err: m.PERSES_IMPORT_INVALID_BODY }, { status: 400 }), ""];
	}
	if (text.length > PERSES_MAX_BYTES * 2) return [Response.json({ err: m.PERSES_FILE_INVALID(m.PERSES_FILE_TOO_LARGE(PERSES_MAX_BYTES / 1024)) }, { status: 400 }), ""];
	return [null, text];
}

export function previewPersesDashboard(text: string): Response {
	const [err, result] = previewPerses(text);
	if (err || !result) return Response.json({ err }, { status: 400 });
	return Response.json({ data: result.preview }, { headers: NO_STORE });
}

export async function importPersesDashboard(text: string): Promise<Response> {
	const m = getMessage();
	const [err, result] = previewPerses(text);
	if (err || !result) return Response.json({ err }, { status: 400 });
	if (!result.preview.importable) return Response.json({ err: m.PERSES_IMPORT_NOTHING }, { status: 400 });
	const created = await importBoardLayout(result.payload);
	if (created.err || !created.data) return Response.json({ err: m.PERSES_IMPORT_FAILED }, { status: 500 });
	const id = (created.data as { id?: string }).id;
	return Response.json({ data: { id, preview: result.preview } }, { status: 201, headers: NO_STORE });
}
