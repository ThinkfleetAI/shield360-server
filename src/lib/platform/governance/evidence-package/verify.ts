import getMessage from "@/constants/messages";
import { parseManifest, sha256Hex } from "./manifest";
import { checkManifestSignature, publishedEvidenceKeys, type PublishedKey, type SignatureCheck } from "./signing";

// SHIELD: evidence packages — checking a manifest someone hands back.
//
// Two answers: whether the signature over the manifest's exact bytes is good
// under the key it names (published at /api/evidence/keys), and whether this
// server recorded a package with that id and that manifest hash. A package
// whose id is known but whose manifest hash differs was changed after it was
// generated. File hashes are checked offline against the manifest, by the
// auditor (docs: evidence-package.mdx), since the files never come back here.
//
// Says nothing about the organisation or environment beyond what the
// manifest itself already says.

export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** The most the public verify route reads of a request body, whatever its headers say. */
export const MAX_VERIFY_BODY_BYTES = 2 * 1024 * 1024;

/**
 * A request body as text, read no further than `maxBytes`: null when it is
 * longer. The declared length is not trusted (a chunked body has none); the
 * stream is cancelled as soon as it passes the limit.
 */
export async function readBodyCapped(request: Request, maxBytes: number = MAX_VERIFY_BODY_BYTES): Promise<string | null> {
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > maxBytes) return null;
	if (!request.body) return "";
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined);
			return null;
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

export type VerifyInput = { manifest: string; signature?: string | null };
export type PackageRecordCheck = "known" | "unknown" | "mismatch";
export type VerifyResult = {
	valid: boolean;
	signature: SignatureCheck;
	record: PackageRecordCheck;
	packageId: string;
	keyId: string | null;
	manifestSha256: string;
	framework: string;
	period: { from: string; to: string };
	generatedAt: string | null;
};

/** Reads `{ manifest, signature }`: the manifest's text and the signature as base64 (or signature.json's text). */
export function parseVerifyBody(body: unknown): [string | null, VerifyInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (typeof raw.manifest !== "string" || !raw.manifest.trim()) return [m.EVIDENCE_VERIFY_NO_MANIFEST, null];
	if (Buffer.byteLength(raw.manifest, "utf8") > MAX_MANIFEST_BYTES) return [m.EVIDENCE_VERIFY_NO_MANIFEST, null];
	if (raw.signature !== undefined && raw.signature !== null && (typeof raw.signature !== "string" || raw.signature.length > 8192)) {
		return [m.EVIDENCE_VERIFY_BAD_SIGNATURE, null];
	}
	return [null, { manifest: raw.manifest, signature: (raw.signature as string | undefined) ?? null }];
}

/** The 64 signature bytes from base64, or from signature.json's `signature`. Null when absent or unreadable. */
export function signatureBytes(value: string | null | undefined): Uint8Array | null {
	if (!value || !value.trim()) return null;
	let text = value.trim();
	if (text.startsWith("{")) {
		try {
			const parsed = JSON.parse(text) as { signature?: unknown };
			if (typeof parsed.signature !== "string") return null;
			text = parsed.signature.trim();
		} catch {
			return null;
		}
	}
	if (!/^[A-Za-z0-9+/=_-]+$/.test(text)) return null;
	const bytes = Buffer.from(text.replace(/-/g, "+").replace(/_/g, "/"), "base64");
	return bytes.length ? new Uint8Array(bytes) : null;
}

export async function verifyEvidence(
	input: VerifyInput,
	keys: PublishedKey[] = publishedEvidenceKeys(),
	findRecord: (packageId: string) => Promise<{ manifestSha256: string; createdAt: Date } | null> = defaultFindRecord
): Promise<[string | null, VerifyResult | null]> {
	const manifest = parseManifest(input.manifest);
	if (!manifest) return [getMessage().EVIDENCE_VERIFY_NOT_MANIFEST, null];
	const bytes = new Uint8Array(Buffer.from(input.manifest, "utf8"));
	const manifestSha256 = sha256Hex(bytes);
	const keyId = manifest.signature.signed ? manifest.signature.keyId : null;
	const signature = checkManifestSignature(bytes, keyId, signatureBytes(input.signature), keys);
	const record = await findRecord(manifest.packageId).catch(() => null);
	const recordCheck: PackageRecordCheck = !record ? "unknown" : record.manifestSha256 === manifestSha256 ? "known" : "mismatch";
	return [
		null,
		{
			// An unsigned package can only be checked against this server's record of it.
			valid: recordCheck === "known" && (signature === "valid" || signature === "unsigned"),
			signature,
			record: recordCheck,
			packageId: manifest.packageId,
			keyId,
			manifestSha256,
			framework: manifest.framework.id,
			period: { from: manifest.period.from, to: manifest.period.to },
			generatedAt: recordCheck === "known" && record ? record.createdAt.toISOString() : null,
		},
	];
}

async function defaultFindRecord(packageId: string) {
	const prisma = (await import("@/lib/prisma")).default;
	return prisma.evidencePackage.findUnique({ where: { id: packageId }, select: { manifestSha256: true, createdAt: true } });
}
