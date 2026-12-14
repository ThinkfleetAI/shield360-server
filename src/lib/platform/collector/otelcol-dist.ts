import { createReadStream, existsSync, readFileSync, statSync } from "fs";
import { join } from "path";

// SHIELD: one-line server install — the Shield360 collector (shield360-otelcol)
// for the servers `shield360 collector system-logs enable` installs it on. The
// platform image carries it gzipped for each server platform with a VERSION
// and SHA256SUMS file (src/Dockerfile, otelcol-dist-builder), so a server
// installs it from its own Shield360 with no access to the repository:
//
//   GET /api/cli/otelcol/targets           file, version and sha256 per platform
//   GET /api/cli/otelcol/download/<file>   the gzipped binary
//
// Both are unauthenticated, as the CLI downloads are: the binary is the same
// for everyone and holds no credential. Sending needs the project's API key.
// The CLI checks the sha256 (of the .gz) before it unpacks anything.

export type OtelcolTarget = { os: "linux" | "windows"; arch: "amd64" | "arm64"; file: string; label: string };

export const OTELCOL_TARGETS: readonly OtelcolTarget[] = Object.freeze([
	{ os: "linux", arch: "amd64", file: "shield360-otelcol-linux-amd64.gz", label: "Linux (x86-64)" },
	{ os: "linux", arch: "arm64", file: "shield360-otelcol-linux-arm64.gz", label: "Linux (arm64)" },
	{ os: "windows", arch: "amd64", file: "shield360-otelcol-windows-amd64.exe.gz", label: "Windows (x86-64)" },
]);

function distDirs(): string[] {
	const configured = process.env.SHIELD360_OTELCOL_DIST_DIR;
	return [...(configured ? [configured] : []), "/app/otelcol-dist"];
}

export const findOtelcolTarget = (file: string): OtelcolTarget | undefined => OTELCOL_TARGETS.find((t) => t.file === file);

/** Absolute path of a built file, or null when this deployment has none. */
export function resolveOtelcolBinary(file: string): string | null {
	if (!findOtelcolTarget(file)) return null;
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

export function otelcolBinarySize(path: string): number | undefined {
	try {
		return statSync(path).size;
	} catch {
		return undefined;
	}
}

export const readOtelcolBinary = (path: string) => createReadStream(path);

function readDistFile(name: string): string | null {
	for (const dir of distDirs()) {
		try {
			const path = join(dir, name);
			if (existsSync(path)) return readFileSync(path, "utf8");
		} catch {
			// unreadable: try the next one
		}
	}
	return null;
}

/** The version beside the binaries; null for a dev build. */
export function otelcolDistVersion(): string | null {
	const value = readDistFile("VERSION")?.trim();
	return value && value !== "dev" ? value : null;
}

/** sha256 per file, from SHA256SUMS (`<hex>  <file>` lines). */
export function otelcolDistChecksums(): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of (readDistFile("SHA256SUMS") ?? "").split("\n")) {
		const match = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S+)$/i);
		if (match) out[match[2]] = match[1].toLowerCase();
	}
	return out;
}

export type ServedOtelcolTarget = OtelcolTarget & { size?: number; version?: string; sha256?: string };

/** Which downloads this deployment can actually serve. */
export function availableOtelcolTargets(): ServedOtelcolTarget[] {
	const version = otelcolDistVersion();
	const checksums = otelcolDistChecksums();
	return OTELCOL_TARGETS.flatMap((target) => {
		const path = resolveOtelcolBinary(target.file);
		return path ? [{ ...target, size: otelcolBinarySize(path), ...(version ? { version } : {}), ...(checksums[target.file] ? { sha256: checksums[target.file] } : {}) }] : [];
	});
}
