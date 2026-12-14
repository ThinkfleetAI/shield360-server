import { createHash } from "crypto";
import { canonicalSettingsJson } from "@/lib/platform/collector/enforcement-settings";

// SHIELD: change control — hashes. A config's hash is of its canonical JSON
// (keys sorted at every depth), so the same config always has the same hash
// however it was stored; a payload's hash is of its exact text.

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

export const configHash = (value: unknown) => sha256(canonicalSettingsJson(value));

/** The live config no longer has the hash a change was made against: applying it would overwrite newer work. */
export class StaleChangeError extends Error {
	constructor() {
		super("stale");
	}
}
