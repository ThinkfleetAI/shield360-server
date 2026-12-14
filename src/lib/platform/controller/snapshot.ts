import { decryptValue, encryptValue } from "@/utils/crypto";

// SHIELD: a lifecycle Stop snapshot is what the controller needs to bring a
// workload back: for a bare Linux process its executable, arguments,
// working directory and environment, and for a naked pod its whole spec.
// Environments and pod specs routinely hold database passwords and API keys,
// so the snapshot is kept encrypted wherever Shield360 stores it (the
// workload's desired state and the queued Start action) and is opened only in
// the poll response that hands the action to the controller.
//
// "{}" stays as it is: it carries nothing, and the lifecycle feature reads it
// as "no snapshot". A value that is already sealed is left alone, and one
// stored before this change is opened as it is, so older snapshots still
// start.

const EMPTY = "{}";

/** The snapshot as it is stored. Throws when no encryption key is configured. */
export function sealSnapshot(snapshot: string): string {
	if (!snapshot || snapshot === EMPTY) return snapshot;
	return encryptValue(snapshot);
}

/** An action payload as the controller needs it. */
export function openPayload(payload: string): string {
	if (!payload) return payload;
	return decryptValue(payload, { logErrors: false });
}
