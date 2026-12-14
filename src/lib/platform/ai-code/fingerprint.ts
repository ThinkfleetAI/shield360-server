import { createHash } from "crypto";

// The server-side twin of cli/internal/coding/detect/fingerprint.go.
//
// The hook fingerprints the lines an agent adds at the moment it adds them;
// this recomputes the same fingerprint from a commit's diff so the two can be
// matched. The two implementations must agree byte for byte, which is why the
// algorithm is versioned: a change here or there is a new version, and a
// mismatch silently matches nothing.
//
//   - trim, then collapse every run of whitespace to one space
//   - skip lines shorter than 8 characters after normalisation, and lines
//     with no letter or digit (braces, parens, commas)
//   - SHA-256 the normalised text, keep the first 16 hex characters

export const FINGERPRINT_ALGO_V1 = "sha256-16/ws/v1";

const MIN_LENGTH = 8;
const HEX_LENGTH = 16;

/** The line as the fingerprint sees it, or null when it is too trivial to fingerprint. */
export function normalizeLine(line: string): string | null {
	const normalised = line.trim().split(/\s+/).filter(Boolean).join(" ");
	if (normalised.length < MIN_LENGTH) return null;
	if (!/[\p{L}\p{N}]/u.test(normalised)) return null;
	return normalised;
}

export function lineFingerprint(line: string): string | null {
	const normalised = normalizeLine(line);
	if (normalised === null) return null;
	return createHash("sha256").update(normalised, "utf8").digest("hex").slice(0, HEX_LENGTH);
}

/** Whether a fingerprint list on a span was made by an algorithm this server can recompute. */
export function isKnownFingerprintAlgo(algo: string | null | undefined): boolean {
	return !algo || algo === FINGERPRINT_ALGO_V1;
}
