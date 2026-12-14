import { Readable } from "stream";
import { statSync } from "fs";
import getMessage from "@/constants/messages";
import { IDE_VSIX, readIdeFile, resolveIdeFile } from "@/lib/platform/ide/dist";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/ide/download/shield360-ide.vsix — the editor extension this
// platform ships. Unauthenticated like the CLI binaries: the package is the
// same for everyone and holds no secrets; it connects with the person's own
// sign-in or key once installed.

async function GETRoute(_request: Request, context: { params: { file: string } }) {
	const m = getMessage();
	if (context.params.file !== IDE_VSIX) return Response.json({ err: m.IDE_DOWNLOAD_UNKNOWN_FILE }, { status: 404 });
	const path = resolveIdeFile(context.params.file);
	if (!path) return Response.json({ err: m.IDE_DOWNLOAD_NOT_BUILT }, { status: 404 });
	let size: number | null = null;
	try {
		size = statSync(path).size;
	} catch {
		size = null;
	}
	const stream = Readable.toWeb(readIdeFile(path)) as ReadableStream;
	return new Response(stream, {
		headers: {
			"Content-Type": "application/vsix",
			"Content-Disposition": `attachment; filename="${IDE_VSIX}"`,
			...(size ? { "Content-Length": String(size) } : {}),
			"Cache-Control": "public, max-age=300",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
