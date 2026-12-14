import getMessage from "@/constants/messages";
import {
	CLI_INSTALLER_DEFAULT_SERVER,
	CLI_INSTALLER_SCRIPTS,
	cliInstallerScript,
	safeInstallerOrigin,
} from "@/lib/platform/collector/cli-dist";
import { installScript, INSTALL_SCRIPTS } from "@/lib/platform/collector/install-script";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/cli/install.sh and /api/cli/install.ps1
//
// The install script for one-line setup:
//
//   curl -fsSL <server>/api/cli/install.sh | SHIELD360_INSTALL_KEY=<key> sh
//
// It downloads the binary for the machine's platform from this server, enrolls
// with the install key and installs the collector and coding-agent hooks. The
// script is generated per request so the server address inside it is the one
// the browser (or curl) reached.
//
// GET /api/cli/install-cli.sh and /api/cli/install-cli.ps1
//
// The binary-only installers from cli/scripts: no key, no enrolment. They
// download from this server's /api/cli/targets and /api/cli/download and
// check the sha256 it publishes. Unauthenticated like the binaries.

function serverOrigin(request: Request): string {
	const headers = request.headers;
	const forwardedHost = headers.get("x-forwarded-host") || headers.get("host");
	const proto = headers.get("x-forwarded-proto");
	if (forwardedHost) {
		const scheme = proto || (forwardedHost.startsWith("localhost") || forwardedHost.startsWith("127.") ? "http" : "https");
		return `${scheme}://${forwardedHost}`;
	}
	try {
		return new URL(request.url).origin;
	} catch {
		return "";
	}
}

const SCRIPT_HEADERS = {
	"Content-Type": "text/plain; charset=utf-8",
	"Cache-Control": "no-store",
};

async function GETRoute(
	request: Request,
	context: { params: { script: string } }
) {
	const m = getMessage();
	const script = context.params.script;
	// SHIELD: the origin comes from request headers and is written into a
	// script, so only a bare scheme://host[:port] is used.
	const origin = safeInstallerOrigin(serverOrigin(request)) ?? CLI_INSTALLER_DEFAULT_SERVER;
	if (Object.hasOwn(CLI_INSTALLER_SCRIPTS, script)) {
		const text = cliInstallerScript(script, origin);
		if (text === null) {
			return Response.json({ err: m.CLI_INSTALLER_NOT_BUILT }, { status: 404 });
		}
		return new Response(text, { headers: SCRIPT_HEADERS });
	}
	if (!INSTALL_SCRIPTS.includes(script)) {
		return Response.json({ err: m.CLI_SCRIPT_UNKNOWN }, { status: 404 });
	}
	return new Response(installScript(script, origin), { headers: SCRIPT_HEADERS });
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
