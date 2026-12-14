import { createReadStream, existsSync, readFileSync, statSync } from "fs";
import { join } from "path";
import { isExtensionId, isExtensionVersion } from "@/lib/platform/extension/ids";

export { EXTENSION_ID_PATTERN, isExtensionId, isExtensionVersion } from "@/lib/platform/extension/ids";

// The browser extension this platform serves, so an administrator can
// force-install it through device management from the Shield360 server itself
// rather than from a web store. Mirrors the CLI downloads in
// lib/platform/collector/cli-dist.ts.
//
// The image build puts the release in SHIELD360_EXTENSION_DIST_DIR (see
// src/Dockerfile). In a source checkout it is whatever
// `extension/scripts/release.mjs` wrote to extension/release. The directory
// holds:
//
//   extension.json            { "id": "<32 chars a-p>" | null, "version": "0.1.123", "signed": bool }
//   shield360-extension.crx   only when signed
//   shield360-extension.zip   always: the unpacked build, for development

export const EXTENSION_CRX = "shield360-extension.crx";
export const EXTENSION_ZIP = "shield360-extension.zip";

export type ExtensionFile = typeof EXTENSION_CRX | typeof EXTENSION_ZIP;

export const EXTENSION_FILES: Record<ExtensionFile, { contentType: string }> = {
	[EXTENSION_CRX]: { contentType: "application/x-chrome-extension" },
	[EXTENSION_ZIP]: { contentType: "application/zip" },
};

export type ExtensionRelease = {
	/** The extension's ID, from the release or, failing that, the configured fallback. */
	id: string | null;
	version: string;
	/** Whether a signed .crx is present, which force-installing needs. */
	signed: boolean;
	/** Which of the two files this deployment actually has. */
	files: { crx: boolean; zip: boolean };
};

function candidateDirs(): string[] {
	const configured = process.env.SHIELD360_EXTENSION_DIST_DIR;
	return [
		...(configured ? [configured] : []),
		"/app/extension-dist",
		// Source checkout: src/client -> repo root -> extension/release
		join(process.cwd(), "..", "..", "extension", "release"),
	];
}

/**
 * The ID a deployment configured before it served its own build
 * (NEXT_PUBLIC_SHIELD360_EXTENSION_ID, for a web-store listing). Used only
 * when the release does not name one.
 */
export function fallbackExtensionId(): string | null {
	const configured = (process.env.NEXT_PUBLIC_SHIELD360_EXTENSION_ID || "").trim();
	return isExtensionId(configured) ? configured : null;
}

/**
 * SHIELD: the extension's Chrome Web Store ID (SHIELD360_EXTENSION_STORE_ID),
 * or null when it is not listed there. The store signs its own copy, so the ID
 * differs from the self-hosted build's; both can be offered side by side.
 */
export function storeExtensionId(): string | null {
	const configured = (process.env.SHIELD360_EXTENSION_STORE_ID || "").trim();
	return isExtensionId(configured) ? configured : null;
}

export const STORE_LISTING_BASE = "https://chromewebstore.google.com/detail";

/** Only the two published names resolve, so no path can be traversed. */
export function findExtensionFile(name: string): ExtensionFile | undefined {
	return name === EXTENSION_CRX || name === EXTENSION_ZIP ? name : undefined;
}

function isFile(path: string): boolean {
	try {
		return existsSync(path) && statSync(path).isFile();
	} catch {
		return false;
	}
}

/** The directory holding extension.json, or null when this deployment has none. */
function releaseDir(): string | null {
	for (const dir of candidateDirs()) {
		if (isFile(join(dir, "extension.json"))) return dir;
	}
	return null;
}

/**
 * The release this deployment serves, or null when it has none or its
 * extension.json is malformed. A malformed file is treated as no release at
 * all rather than half-trusted: it would otherwise put an unchecked ID or
 * version into device policy.
 */
export function readExtensionRelease(): ExtensionRelease | null {
	const dir = releaseDir();
	if (!dir) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(join(dir, "extension.json"), "utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
	const { id, version, signed } = parsed as Record<string, unknown>;
	if (id !== null && id !== undefined && !isExtensionId(id)) return null;
	if (!isExtensionVersion(version)) return null;
	if (typeof signed !== "boolean") return null;

	const files = { crx: isFile(join(dir, EXTENSION_CRX)), zip: isFile(join(dir, EXTENSION_ZIP)) };
	const resolvedId = (id as string | null | undefined) ?? fallbackExtensionId();
	return {
		id: resolvedId,
		version,
		// A signed build is only usable for force-install when the .crx is
		// actually there and the ID it was signed with is known.
		signed: signed && files.crx && resolvedId !== null,
		files,
	};
}

/**
 * SHIELD: why this deployment cannot have the extension force-installed from
 * it, or null when it can. Device management (Intune, Group Policy, Jamf,
 * Google Admin) installs only a signed .crx whose ID it is told, so each of
 * these makes a force-install fail on every machine:
 *
 *   not_bundled     no release in the image (or its extension.json is malformed)
 *   unsigned_build  the image was built without the signing key, so it has the
 *                   development ZIP only
 *   crx_missing     extension.json says signed but the .crx is not there
 *   id_unknown      signed, but neither the release nor
 *                   NEXT_PUBLIC_SHIELD360_EXTENSION_ID names the ID
 */
export type ExtensionSigningProblem = "not_bundled" | "unsigned_build" | "crx_missing" | "id_unknown";

export function extensionSigningProblem(): ExtensionSigningProblem | null {
	const release = readExtensionRelease();
	if (!release) return "not_bundled";
	if (release.signed) return null;
	const dir = releaseDir();
	let declared = false;
	try {
		declared = dir ? (JSON.parse(readFileSync(join(dir, "extension.json"), "utf8")) as { signed?: unknown }).signed === true : false;
	} catch {
		declared = false;
	}
	if (!declared) return "unsigned_build";
	if (!release.files.crx) return "crx_missing";
	return "id_unknown";
}

/**
 * SHIELD: one line for the server log at start-up, so whoever runs a
 * self-hosted image sees whether it can force-install the extension before a
 * device-management rollout fails on every machine.
 */
export function extensionSigningLogLine(): { level: "info" | "warn"; message: string } {
	const problem = extensionSigningProblem();
	if (!problem) {
		const release = readExtensionRelease();
		return {
			level: "info",
			message: `Browser extension: signed .crx ${release?.version ?? "?"} (ID ${release?.id ?? "?"}) is served for device-management force-install`,
		};
	}
	const storeId = storeExtensionId();
	if (storeId) {
		return {
			level: "info",
			message: `Browser extension: no signed .crx in this image (${problem}); device management installs the Chrome Web Store listing ${storeId} instead`,
		};
	}
	const reasons: Record<ExtensionSigningProblem, string> = {
		not_bundled: "this image does not include the browser extension",
		unsigned_build: "this image's browser extension is not signed (extension.json signed: false)",
		crx_missing: "extension.json says signed but shield360-extension.crx is missing",
		id_unknown: "the signed extension's ID is unknown (set NEXT_PUBLIC_SHIELD360_EXTENSION_ID)",
	};
	return {
		level: "warn",
		message: `Browser extension: ${reasons[problem]}. Force-installing it through Intune, Group Policy, Jamf or Google Admin will fail. Use a signed Shield360 image (built with the extension signing key) or install from the Chrome Web Store listing; see Collector setup -> Browser extension.`,
	};
}

/** Absolute path of a served file, or null when this deployment has none. */
export function resolveExtensionFile(name: string): string | null {
	const file = findExtensionFile(name);
	if (!file) return null;
	// Nothing is served from a release whose extension.json is missing or
	// malformed, the same as the update manifest and the admin screen.
	const dir = releaseDir();
	if (!dir || !readExtensionRelease()) return null;
	const path = join(dir, file);
	return isFile(path) ? path : null;
}

export function extensionFileSize(path: string): number | undefined {
	try {
		return statSync(path).size;
	} catch {
		return undefined;
	}
}

export function readExtensionFile(path: string) {
	return createReadStream(path);
}
