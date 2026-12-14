import { createHash } from "crypto";

// SHIELD: host agent decoys on the shared crumb spec
// (agent-guides/edge-deception-spec.md, cli/internal/crumb). Server only.
//
// A host's decoy files carry crumbs minted for the host's fingerprint, with
// the environment's crumb secret (the one Edge uses). Shield360 knows each
// host's fingerprint, so a crumb owner Edge or another host reports can be
// named: "planted on host-x".

/** Crumb defaults (the spec's): daily epochs, one epoch of grace. */
export const CRUMB_EPOCH_SECONDS = 86_400;
export const CRUMB_GRACE = 1;

/** A host's crumb owner: hex(SHA-256("s360-fp|v1|host|" + collector id)[0:6]). */
export function hostFingerprint(deviceId: string): string {
	return createHash("sha256").update(`s360-fp|v1|host|${deviceId}`).digest().subarray(0, 6).toString("hex");
}

export const FP_RE = /^[0-9a-f]{12}$/;
