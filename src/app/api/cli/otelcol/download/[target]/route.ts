import { Readable } from "stream";
import getMessage from "@/constants/messages";
import { findOtelcolTarget, otelcolBinarySize, readOtelcolBinary, resolveOtelcolBinary } from "@/lib/platform/collector/otelcol-dist";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: one-line server install — GET /api/cli/otelcol/download/<file>: the
// gzipped collector for one server platform. Unauthenticated, as the CLI
// downloads are; the name is matched against a fixed list, so no path can be
// traversed.

async function GETRoute(_request: Request, context: { params: { target: string } }) {
	const m = getMessage();
	const target = findOtelcolTarget(context.params.target);
	if (!target) return Response.json({ err: m.OTELCOL_DOWNLOAD_UNKNOWN_TARGET }, { status: 404 });
	const path = resolveOtelcolBinary(target.file);
	if (!path) return Response.json({ err: m.OTELCOL_DOWNLOAD_NOT_BUILT }, { status: 404 });
	const size = otelcolBinarySize(path);
	return new Response(Readable.toWeb(readOtelcolBinary(path)) as ReadableStream, {
		headers: {
			"Content-Type": "application/gzip",
			"Content-Disposition": `attachment; filename="${target.file}"`,
			...(size ? { "Content-Length": String(size) } : {}),
			"Cache-Control": "no-store",
		},
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
