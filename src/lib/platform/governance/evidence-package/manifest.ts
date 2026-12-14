import { createHash } from "node:crypto";

// SHIELD: evidence packages — the manifest.
//
// manifest.json lists every other file in the package with its SHA-256 and
// size, and says which environment, framework and period the package covers,
// when it was generated and by whom (a user id, nothing more). The signature
// (manifest.sig, raw Ed25519) is over manifest.json's exact bytes, so
// checking the signature and then each file's hash proves no file was
// changed, added to the list or taken from it.
//
// Pure: no database, no key. build.ts assembles, signing.ts signs.

export const MANIFEST_TYPE = "shield360.evidence-package";
export const MANIFEST_SCHEMA_VERSION = 1;
export const MANIFEST_PATH = "manifest.json";
export const SIGNATURE_PATH = "manifest.sig";
export const SIGNATURE_INFO_PATH = "signature.json";
export const PUBLIC_KEY_PATH = "public-key.pem";
/** Written beside the manifest; never listed in it (they are about it). */
export const UNLISTED = [MANIFEST_PATH, SIGNATURE_PATH, SIGNATURE_INFO_PATH, PUBLIC_KEY_PATH];

export type ManifestFile = { path: string; sha256: string; bytes: number };

/**
 * SHIELD: compliance per app — a package generated for one app says so: the
 * app (asset key, name, service name), the files whose contents were narrowed
 * to it, and the files that hold the environment's evidence as a whole
 * because their source cannot be narrowed to one app. Absent on an
 * environment's package, so those manifests are byte for byte what they were.
 */
export type ManifestScope = {
	kind: "app";
	assetKey: string;
	name: string;
	serviceName: string;
	appScopedFiles: string[];
	organizationWideFiles: string[];
};

export type EvidenceManifest = {
	type: typeof MANIFEST_TYPE;
	schemaVersion: typeof MANIFEST_SCHEMA_VERSION;
	packageId: string;
	generatedAt: string;
	generatedBy: { userId: string | null };
	organisationId: string | null;
	environment: { databaseConfigId: string; projectId: string | null; name: string | null };
	framework: { id: string; name: string; version: string };
	period: { from: string; to: string };
	/** SHIELD: compliance per app — present only on a package for one app. */
	scope?: ManifestScope;
	signature: { signed: boolean; algorithm: string | null; keyId: string | null };
	disclaimer: string;
	files: ManifestFile[];
};

export const sha256Hex = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");

export function manifestFiles(files: { path: string; data: Uint8Array }[]): ManifestFile[] {
	return files
		.filter((f) => !UNLISTED.includes(f.path))
		.map((f) => ({ path: f.path, sha256: sha256Hex(f.data), bytes: f.data.length }))
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The manifest's bytes: two-space JSON with a final newline, in the key order above. */
export function serialiseManifest(manifest: EvidenceManifest): string {
	const ordered: EvidenceManifest = {
		type: manifest.type,
		schemaVersion: manifest.schemaVersion,
		packageId: manifest.packageId,
		generatedAt: manifest.generatedAt,
		generatedBy: { userId: manifest.generatedBy.userId },
		organisationId: manifest.organisationId,
		environment: { databaseConfigId: manifest.environment.databaseConfigId, projectId: manifest.environment.projectId, name: manifest.environment.name },
		framework: { id: manifest.framework.id, name: manifest.framework.name, version: manifest.framework.version },
		period: { from: manifest.period.from, to: manifest.period.to },
		...(manifest.scope
			? {
					scope: {
						kind: manifest.scope.kind,
						assetKey: manifest.scope.assetKey,
						name: manifest.scope.name,
						serviceName: manifest.scope.serviceName,
						appScopedFiles: [...manifest.scope.appScopedFiles],
						organizationWideFiles: [...manifest.scope.organizationWideFiles],
					},
				}
			: {}),
		signature: { signed: manifest.signature.signed, algorithm: manifest.signature.algorithm, keyId: manifest.signature.keyId },
		disclaimer: manifest.disclaimer,
		files: manifest.files.map((f) => ({ path: f.path, sha256: f.sha256, bytes: f.bytes })),
	};
	return `${JSON.stringify(ordered, null, 2)}\n`;
}

const HEX64 = /^[0-9a-f]{64}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads a manifest someone hands back. Checks its shape, not its truth: that
 * is the signature's job. Returns null for anything that is not one.
 */
export function parseManifest(text: string): EvidenceManifest | null {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const m = raw as Record<string, any>;
	if (m.type !== MANIFEST_TYPE || m.schemaVersion !== MANIFEST_SCHEMA_VERSION) return null;
	if (typeof m.packageId !== "string" || !ID.test(m.packageId)) return null;
	if (!m.period || !DAY.test(String(m.period.from)) || !DAY.test(String(m.period.to))) return null;
	if (!m.signature || typeof m.signature.signed !== "boolean") return null;
	if (m.signature.keyId !== null && (typeof m.signature.keyId !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(m.signature.keyId))) return null;
	if (!m.environment || typeof m.environment.databaseConfigId !== "string") return null;
	if (!m.framework || typeof m.framework.id !== "string") return null;
	// SHIELD: compliance per app — the scope, when there is one, is an app's.
	if (m.scope !== undefined && !validScope(m.scope)) return null;
	if (!Array.isArray(m.files) || m.files.length > 1000) return null;
	for (const f of m.files) {
		if (!f || typeof f.path !== "string" || typeof f.sha256 !== "string" || !HEX64.test(f.sha256) || typeof f.bytes !== "number") return null;
	}
	return m as EvidenceManifest;
}

const stringList = (v: unknown) => Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === "string");

/** SHIELD: compliance per app — a manifest scope's shape. */
function validScope(v: unknown): v is ManifestScope {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const s = v as Record<string, unknown>;
	return (
		s.kind === "app" &&
		typeof s.assetKey === "string" &&
		typeof s.name === "string" &&
		typeof s.serviceName === "string" &&
		stringList(s.appScopedFiles) &&
		stringList(s.organizationWideFiles)
	);
}

export type FileCheck = { path: string; status: "ok" | "changed" | "missing" | "unlisted" };

/** Each file against the manifest: changed, missing from the package, or in it but not listed. */
export function checkFiles(manifest: EvidenceManifest, files: { path: string; data: Uint8Array }[]): FileCheck[] {
	const byPath = new Map(files.map((f) => [f.path, f]));
	const listed = new Set(manifest.files.map((f) => f.path));
	const results: FileCheck[] = manifest.files.map((entry) => {
		const file = byPath.get(entry.path);
		if (!file) return { path: entry.path, status: "missing" };
		return { path: entry.path, status: sha256Hex(file.data) === entry.sha256 && file.data.length === entry.bytes ? "ok" : "changed" };
	});
	for (const file of files) {
		if (!listed.has(file.path) && !UNLISTED.includes(file.path)) results.push({ path: file.path, status: "unlisted" });
	}
	return results;
}
