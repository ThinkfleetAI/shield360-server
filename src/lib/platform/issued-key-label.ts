// SHIELD: how a key Shield360 issued (API key, collector install key, proxy
// key, agent token) is told apart in a list. Its public type marker and the
// id of its record, which is a random identifier unrelated to the secret —
// never any of the key's own characters. A key's first or last characters
// narrow an attacker's guess, so none is stored or shown.

/** `shield360-… #k3x9q2ab`: the type marker, then the last 8 characters of the record id. */
export function issuedKeyLabel(typePrefix: string, recordId: string): string {
	const id = String(recordId || "").slice(-8);
	return id ? `${typePrefix}… #${id}` : `${typePrefix}…`;
}
