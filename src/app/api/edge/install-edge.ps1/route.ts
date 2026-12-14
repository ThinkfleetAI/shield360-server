import getMessage from "@/constants/messages";
import { CLI_INSTALLER_DEFAULT_SERVER, safeInstallerOrigin } from "@/lib/platform/collector/cli-dist";
import { edgeInstallerScript, edgeRequestOrigin } from "@/lib/platform/edge/edge-dist";

export const dynamic = "force-dynamic";

// GET /api/edge/install-edge.ps1 — the Shield360 Edge installer
// (deploy/edge/install-edge.ps1), defaulting to the server that served it. It
// downloads from this server's /api/edge/targets and /api/edge/download and
// checks the sha256 published there. Unauthenticated like the binaries.

export async function GET(request: Request) {
	// SHIELD: the origin comes from request headers and is written into a
	// script, so only a bare scheme://host[:port] is used.
	const origin = safeInstallerOrigin(edgeRequestOrigin(request)) ?? CLI_INSTALLER_DEFAULT_SERVER;
	const text = edgeInstallerScript("install-edge.ps1", origin);
	if (text === null) {
		return Response.json({ err: getMessage().EDGE_INSTALLER_NOT_BUILT }, { status: 404 });
	}
	return new Response(text, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}
