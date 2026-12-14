import { createReadStream, existsSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { CLI_INSTALLER_DEFAULT_SERVER, safeInstallerOrigin } from "@/lib/platform/collector/cli-dist";

// SHIELD: Shield360 Edge downloads. The platform image carries the
// shield360-edge binary for every platform (src/Dockerfile, edge-builder
// stage) with a VERSION and SHA256SUMS file, the way it carries the CLI
// (cli-dist.ts), so a customer installs Edge from their own Shield360 server
// with no access to the source repository:
//
//   GET /api/edge/targets            file, version and sha256 per platform
//   GET /api/edge/download/<file>    the binary
//   GET /api/edge/install-edge.sh    installer (macOS, Linux)
//   GET /api/edge/install-edge.ps1   installer (Windows)
//
// All four are unauthenticated: the binary is the same for everyone and holds
// no credential. Enrolling still needs an Edge enrollment token.

export type EdgeTarget = {
	os: "darwin" | "linux" | "windows";
	arch: "amd64" | "arm64";
	/** File name, which is also the download path segment. */
	file: string;
	label: string;
};

export const EDGE_TARGETS: readonly EdgeTarget[] = Object.freeze([
	{ os: "linux", arch: "amd64", file: "shield360-edge-linux-amd64", label: "Linux (x86-64)" },
	{ os: "linux", arch: "arm64", file: "shield360-edge-linux-arm64", label: "Linux (arm64)" },
	{ os: "darwin", arch: "arm64", file: "shield360-edge-darwin-arm64", label: "macOS (Apple silicon)" },
	{ os: "darwin", arch: "amd64", file: "shield360-edge-darwin-amd64", label: "macOS (Intel)" },
	{ os: "windows", arch: "amd64", file: "shield360-edge-windows-amd64.exe", label: "Windows (x86-64)" },
	{ os: "windows", arch: "arm64", file: "shield360-edge-windows-arm64.exe", label: "Windows (arm64)" },
]);

function distDirs(): string[] {
	const configured = process.env.SHIELD360_EDGE_DIST_DIR;
	return [
		...(configured ? [configured] : []),
		"/app/edge-dist",
		// Source checkout: src/client -> repo root -> cli/dist/edge
		join(process.cwd(), "..", "..", "cli", "dist", "edge"),
	];
}

export function findEdgeTarget(file: string): EdgeTarget | undefined {
	return EDGE_TARGETS.find((t) => t.file === file);
}

/** Absolute path of a built binary, or null when this deployment has none. */
export function resolveEdgeBinary(file: string): string | null {
	if (!findEdgeTarget(file)) return null;
	for (const dir of distDirs()) {
		const path = join(dir, file);
		try {
			if (existsSync(path) && statSync(path).isFile()) return path;
		} catch {
			// unreadable directory: try the next one
		}
	}
	return null;
}

export function edgeBinarySize(path: string): number | undefined {
	try {
		return statSync(path).size;
	} catch {
		return undefined;
	}
}

export function readEdgeBinary(path: string) {
	return createReadStream(path);
}

/** The version the served binaries report (the VERSION file beside them). */
export function edgeDistVersion(): string | null {
	for (const dir of distDirs()) {
		try {
			const path = join(dir, "VERSION");
			if (!existsSync(path)) continue;
			const value = readFileSync(path, "utf8").trim();
			return value && value !== "dev" ? value : null;
		} catch {
			// unreadable: try the next one
		}
	}
	return null;
}

/** sha256 per file, from the SHA256SUMS the build writes (`<hex>  <file>` lines). */
export function edgeDistChecksums(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const dir of distDirs()) {
		try {
			const path = join(dir, "SHA256SUMS");
			if (!existsSync(path)) continue;
			for (const line of readFileSync(path, "utf8").split("\n")) {
				const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S+)$/i);
				if (match) out[match[2]] = match[1].toLowerCase();
			}
			return out;
		} catch {
			// unreadable: try the next one
		}
	}
	return out;
}

export type ServedEdgeTarget = EdgeTarget & { size?: number; version?: string; sha256?: string };

/** Which downloads this deployment can actually serve. */
export function availableEdgeTargets(): ServedEdgeTarget[] {
	const version = edgeDistVersion();
	const checksums = edgeDistChecksums();
	return EDGE_TARGETS.flatMap((target) => {
		const path = resolveEdgeBinary(target.file);
		return path
			? [
					{
						...target,
						size: edgeBinarySize(path),
						...(version ? { version } : {}),
						...(checksums[target.file] ? { sha256: checksums[target.file] } : {}),
					},
				]
			: [];
	});
}

// The installers (deploy/edge/install-edge.sh and install-edge.ps1). The
// image copies them beside the binaries; a source checkout reads them from
// deploy/edge.
export const EDGE_INSTALLER_SCRIPTS: Readonly<Record<string, string>> = Object.freeze({
	"install-edge.sh": "install-edge.sh",
	"install-edge.ps1": "install-edge.ps1",
});

/**
 * The line each installer names its default server on, rewritten to the
 * server that serves the script. Keep these in step with the scripts.
 */
const DEFAULT_SERVER_LINES: Record<string, (server: string) => string> = {
	"install-edge.sh": (server) => `SHIELD360_DEFAULT_URL="${server}"`,
	"install-edge.ps1": (server) => `$DefaultServer = '${server}'`,
};

/** The installer text, defaulting to `serverOrigin`, or null when not shipped. */
export function edgeInstallerScript(name: string, serverOrigin: string): string | null {
	const file = EDGE_INSTALLER_SCRIPTS[name];
	if (!file) return null;
	const dirs = [...distDirs(), join(process.cwd(), "..", "..", "deploy", "edge")];
	for (const dir of dirs) {
		try {
			const path = join(dir, file);
			if (!existsSync(path)) continue;
			const text = readFileSync(path, "utf8");
			// Only a bare scheme://host[:port] is ever written into a script.
			const origin = safeInstallerOrigin(serverOrigin) ?? CLI_INSTALLER_DEFAULT_SERVER;
			const line = DEFAULT_SERVER_LINES[file];
			// A function replacer, so `$` in the line is never read as a pattern.
			return text.replace(line(CLI_INSTALLER_DEFAULT_SERVER), () => line(origin));
		} catch {
			// unreadable: try the next one
		}
	}
	return null;
}

/** The address the request reached, from the proxy's forwarded headers. */
export function edgeRequestOrigin(request: Request): string {
	const headers = request.headers;
	const host = headers.get("x-forwarded-host") || headers.get("host");
	const proto = headers.get("x-forwarded-proto");
	if (host) {
		const scheme = proto || (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
		return `${scheme}://${host}`;
	}
	try {
		return new URL(request.url).origin;
	} catch {
		return "";
	}
}
