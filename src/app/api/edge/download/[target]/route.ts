import { Readable } from "stream";
import getMessage from "@/constants/messages";
import { edgeBinarySize, findEdgeTarget, readEdgeBinary, resolveEdgeBinary } from "@/lib/platform/edge/edge-dist";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/edge/download/shield360-edge-<os>-<arch>[.exe]
//
// Serves the Shield360 Edge binary this platform ships. Unauthenticated on
// purpose, as /api/cli/download is: the same binary for everyone, with no
// credential in it. Enrolling still needs an Edge enrollment token.

async function GETRoute(_request: Request, context: { params: { target: string } }) {
	const m = getMessage();
	// The name is matched against a fixed list, so no path can be traversed.
	const target = findEdgeTarget(context.params.target);
	if (!target) {
		return Response.json({ err: m.EDGE_DOWNLOAD_UNKNOWN_TARGET }, { status: 404 });
	}
	const path = resolveEdgeBinary(target.file);
	if (!path) {
		return Response.json({ err: m.EDGE_DOWNLOAD_NOT_BUILT }, { status: 404 });
	}
	const size = edgeBinarySize(path);
	const stream = Readable.toWeb(readEdgeBinary(path)) as ReadableStream;
	return new Response(stream, {
		headers: {
			"Content-Type": "application/octet-stream",
			"Content-Disposition": `attachment; filename="${target.file}"`,
			...(size ? { "Content-Length": String(size) } : {}),
			"Cache-Control": "no-store",
		},
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
