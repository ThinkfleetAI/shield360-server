import { Readable } from "stream";
import getMessage from "@/constants/messages";
import {
	cliBinarySize,
	findCliTarget,
	readCliBinary,
	resolveCliBinary,
} from "@/lib/platform/collector/cli-dist";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/cli/download/shield360-<os>-<arch>[.exe]
//
// Serves the CLI binary this platform ships, so a machine can be set up from
// the Shield360 server rather than a public release channel. Unauthenticated
// on purpose: it is the same binary for everyone and carries no credential,
// and the install script fetches it before the machine has one.

async function GETRoute(
	_request: Request,
	context: { params: { target: string } }
) {
	const m = getMessage();
	// The name is matched against a fixed list, so no path can be traversed.
	const target = findCliTarget(context.params.target);
	if (!target) {
		return Response.json({ err: m.CLI_DOWNLOAD_UNKNOWN_TARGET }, { status: 404 });
	}
	const path = resolveCliBinary(target.file);
	if (!path) {
		return Response.json({ err: m.CLI_DOWNLOAD_NOT_BUILT }, { status: 404 });
	}

	const size = cliBinarySize(path);
	const stream = Readable.toWeb(readCliBinary(path)) as ReadableStream;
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
