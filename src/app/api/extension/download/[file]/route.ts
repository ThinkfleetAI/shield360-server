import { Readable } from "stream";
import getMessage from "@/constants/messages";
import {
	EXTENSION_FILES,
	extensionFileSize,
	findExtensionFile,
	readExtensionFile,
	resolveExtensionFile,
} from "@/lib/platform/extension/dist";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/extension/download/shield360-extension.crx | shield360-extension.zip
//
// Serves the browser extension this platform ships, so managed browsers can
// install it from the Shield360 server. Unauthenticated on purpose: browsers
// fetch the .crx from the update manifest without cookies, and the extension
// is the same package for everyone and contains no secrets. Its configuration
// (the server URL and install key) comes from device policy, not the package.

async function GETRoute(_request: Request, context: { params: { file: string } }) {
	const m = getMessage();
	// The name is matched against two fixed names, so no path can be traversed.
	const file = findExtensionFile(context.params.file);
	if (!file) {
		return Response.json({ err: m.EXTENSION_DOWNLOAD_UNKNOWN_FILE }, { status: 404 });
	}
	const path = resolveExtensionFile(file);
	if (!path) {
		return Response.json({ err: m.EXTENSION_DOWNLOAD_NOT_BUILT }, { status: 404 });
	}

	const size = extensionFileSize(path);
	const stream = Readable.toWeb(readExtensionFile(path)) as ReadableStream;
	return new Response(stream, {
		headers: {
			"Content-Type": EXTENSION_FILES[file].contentType,
			"Content-Disposition": `attachment; filename="${file}"`,
			...(size ? { "Content-Length": String(size) } : {}),
			"Cache-Control": "public, max-age=300",
			"X-Content-Type-Options": "nosniff",
		},
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
