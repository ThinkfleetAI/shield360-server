import { createReadStream, existsSync, readFileSync, statSync } from "fs";
import { join } from "path";

// The CLI binaries this platform serves, so a machine can be set up from the
// Shield360 server itself rather than from a public release channel.
//
// The image build puts them in SHIELD360_CLI_DIST_DIR (see src/Dockerfile).
// In a source checkout they are whatever `cli/scripts/build-binaries.sh`
// produced.

export type CliTarget = {
	os: "darwin" | "linux" | "windows";
	arch: "amd64" | "arm64" | "universal";
	/** An installer package rather than a bare binary. */
	installer?: boolean;
	/** File name, which is also the download path segment. */
	file: string;
	label: string;
};

export const CLI_TARGETS: CliTarget[] = [
	{ os: "darwin", arch: "arm64", file: "shield360-darwin-arm64", label: "macOS (Apple silicon)" },
	{ os: "darwin", arch: "amd64", file: "shield360-darwin-amd64", label: "macOS (Intel)" },
	{ os: "linux", arch: "amd64", file: "shield360-linux-amd64", label: "Linux (x86-64)" },
	{ os: "linux", arch: "arm64", file: "shield360-linux-arm64", label: "Linux (arm64)" },
	{ os: "windows", arch: "amd64", file: "shield360-windows-amd64.exe", label: "Windows (x86-64)" },
	{ os: "windows", arch: "arm64", file: "shield360-windows-arm64.exe", label: "Windows (arm64)" },
];

// Installers are built and signed on the platform they target
// (.github/workflows/sign-cli.yml), so a deployment has them only when its
// pipeline signs the CLI.
export const CLI_INSTALLERS: CliTarget[] = [
	{
		os: "darwin",
		arch: "universal",
		file: "shield360-macos.pkg",
		label: "macOS installer (.pkg)",
		installer: true,
	},
	{
		os: "windows",
		arch: "amd64",
		file: "shield360-windows-amd64.msi",
		label: "Windows installer (.msi, x86-64)",
		installer: true,
	},
	{
		os: "windows",
		arch: "arm64",
		file: "shield360-windows-arm64.msi",
		label: "Windows installer (.msi, arm64)",
		installer: true,
	},
];

const ALL_DOWNLOADS = [...CLI_INSTALLERS, ...CLI_TARGETS];

function candidateDirs(): string[] {
	const configured = process.env.SHIELD360_CLI_DIST_DIR;
	return [
		...(configured ? [configured] : []),
		"/app/cli-dist",
		// Source checkout: src/client -> repo root -> cli/dist
		join(process.cwd(), "..", "..", "cli", "dist"),
	];
}

export function findCliTarget(file: string): CliTarget | undefined {
	return ALL_DOWNLOADS.find((t) => t.file === file);
}

/**
 * Whether a build was signed and notarized. The build script writes a
 * `.signed` marker beside the artifact, because nothing in the file itself can
 * be checked from Linux.
 */
export function isSignedBuild(path: string): boolean {
	try {
		return existsSync(`${path}.signed`);
	} catch {
		return false;
	}
}

/** Absolute path of a built binary, or null when this deployment has none. */
export function resolveCliBinary(file: string): string | null {
	if (!findCliTarget(file)) return null;
	for (const dir of candidateDirs()) {
		const path = join(dir, file);
		try {
			if (existsSync(path) && statSync(path).isFile()) return path;
		} catch {
			// unreadable directory: try the next one
		}
	}
	return null;
}

export function cliBinarySize(path: string): number | undefined {
	try {
		return statSync(path).size;
	} catch {
		return undefined;
	}
}

export function readCliBinary(path: string) {
	return createReadStream(path);
}

/**
 * The version the served binaries report, from the VERSION file the build
 * writes beside them. Null when a checkout has binaries but no VERSION (an
 * old local build), in which case installed machines never update from it.
 */
export function cliDistVersion(): string | null {
	for (const dir of candidateDirs()) {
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
export function cliDistChecksums(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const dir of candidateDirs()) {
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

export type ServedCliTarget = CliTarget & { size?: number; signed?: boolean; version?: string; sha256?: string };

/** Which downloads this deployment can actually serve, installers first. */
export function availableCliTargets(): ServedCliTarget[] {
	const version = cliDistVersion();
	const checksums = cliDistChecksums();
	return ALL_DOWNLOADS.flatMap((target) => {
		const path = resolveCliBinary(target.file);
		return path
			? [
					{
						...target,
						size: cliBinarySize(path),
						signed: isSignedBuild(path),
						...(version ? { version } : {}),
						...(checksums[target.file] ? { sha256: checksums[target.file] } : {}),
					},
				]
			: [];
	});
}

// The binary-only installers (cli/scripts/install.sh and install.ps1), served
// as /api/cli/install-cli.sh and /api/cli/install-cli.ps1 so a customer can
// install the CLI with one command and no GitHub access. The image copies them
// beside the binaries; a source checkout reads them from cli/scripts.
export const CLI_INSTALLER_SCRIPTS: Record<string, string> = {
	"install-cli.sh": "install.sh",
	"install-cli.ps1": "install.ps1",
	// SHIELD: one-line server install — the CLI, the collector and the system logs service.
	"install-server.sh": "install-server.sh",
	"install-server.ps1": "install-server.ps1",
};

/**
 * The address each installer falls back to, written into the script as a
 * whole line so the server can swap in its own origin. Keep these in step
 * with cli/scripts/install.sh and install.ps1.
 */
export const CLI_INSTALLER_DEFAULT_SERVER = "https://app.shield360.ai";
const DEFAULT_SERVER_LINES: Record<string, (server: string) => string> = {
	"install.sh": (server) => `SHIELD360_DEFAULT_URL="${server}"`,
	"install.ps1": (server) => `$DefaultServer = '${server}'`,
	"install-server.sh": (server) => `SHIELD360_DEFAULT_URL="${server}"`,
	"install-server.ps1": (server) => `$DefaultServer = '${server}'`,
};

// Only a bare scheme://host[:port] is written into a script. The origin comes
// from request headers, so anything else (quotes, `$`, paths) could turn into
// shell or PowerShell code; it falls back to the public default instead.
const SAFE_ORIGIN = /^https?:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9._-]+)(:\d{1,5})?$/;

export function safeInstallerOrigin(origin: string): string | null {
	return SAFE_ORIGIN.test(origin) ? origin : null;
}

/** The installer script text, defaulting to `serverOrigin`, or null when not shipped. */
export function cliInstallerScript(name: string, serverOrigin: string): string | null {
	const file = CLI_INSTALLER_SCRIPTS[name];
	if (!file) return null;
	const dirs = [...candidateDirs(), join(process.cwd(), "..", "..", "cli", "scripts")];
	for (const dir of dirs) {
		try {
			const path = join(dir, file);
			if (!existsSync(path)) continue;
			const text = readFileSync(path, "utf8");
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
