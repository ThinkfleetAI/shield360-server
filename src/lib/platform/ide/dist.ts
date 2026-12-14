import { createReadStream, existsSync, readFileSync, statSync } from "fs";
import { join } from "path";

// SHIELD: the VS Code / Cursor / Windsurf extension this platform serves, so a
// developer installs it from the Shield360 server rather than a marketplace it
// is not on yet. Mirrors lib/platform/extension/dist.ts.
//
// The image build puts it in SHIELD360_IDE_DIST_DIR (see src/Dockerfile,
// stage ide-builder). The directory holds:
//
//   ide.json              { "version": "0.1.0" }
//   shield360-ide.vsix    the package; one file installs in all three editors

export const IDE_VSIX = "shield360-ide.vsix";
export const IDE_DOWNLOAD_PATH = "/api/ide/download";
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/;

export type IdeRelease = { version: string; size: number | null };

function candidateDirs(): string[] {
	const configured = process.env.SHIELD360_IDE_DIST_DIR;
	return [
		...(configured ? [configured] : []),
		"/app/ide-dist",
		// Source checkout: src/client -> repo root -> ide/vscode (after `npm run package` there)
		join(process.cwd(), "..", "..", "ide", "vscode"),
	];
}

function isFile(path: string): boolean {
	try {
		return existsSync(path) && statSync(path).isFile();
	} catch {
		return false;
	}
}

function releaseDir(): string | null {
	for (const dir of candidateDirs()) {
		if (isFile(join(dir, "ide.json")) && isFile(join(dir, IDE_VSIX))) return dir;
	}
	return null;
}

/** The release this deployment serves, or null when it has none or ide.json is malformed. */
export function readIdeRelease(): IdeRelease | null {
	const dir = releaseDir();
	if (!dir) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(join(dir, "ide.json"), "utf8"));
	} catch {
		return null;
	}
	const version = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>).version : null;
	if (typeof version !== "string" || !VERSION.test(version)) return null;
	let size: number | null = null;
	try {
		size = statSync(join(dir, IDE_VSIX)).size;
	} catch {
		size = null;
	}
	return { version, size };
}

/** Only the one published name resolves, so no path can be traversed. */
export function resolveIdeFile(name: string): string | null {
	if (name !== IDE_VSIX) return null;
	const dir = releaseDir();
	return dir ? join(dir, IDE_VSIX) : null;
}

export function readIdeFile(path: string) {
	return createReadStream(path);
}
