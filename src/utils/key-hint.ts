import getMessage from "@/constants/messages";

// SHIELD: how a key's hint fingerprint reads on screen. The server sends it as
// a token, `[key_hint:fp_xxxxxxxx]`, so it is never mistaken for any part of
// the key; on screen the fingerprint alone is enough, and the bracketed token
// reads like a template placeholder that was never filled in.

const KEY_HINT_TOKEN = /\[key_hint:(fp_[0-9a-f]+)?\]/g;
const ONE_TOKEN = /^\[key_hint:(?:fp_)?([0-9a-f]*)\]$/;

export function displayKeyHint(text: string): string {
	return text.replace(KEY_HINT_TOKEN, (_, fingerprint: string | undefined) => fingerprint || "—");
}

export type KeyDisplay = {
	/** The key's name at the vendor, or "Unnamed <product> key". Never an id. */
	primary: string;
	/** A short fingerprint of the key's hint: "Fingerprint 6a6a819e". */
	secondary: string;
	/** What the fingerprint is, and the vendor's key id for finding it there. */
	title: string;
};

/**
 * A vendor key as a person reads it: its name first, then a short fingerprint.
 * Raw ids (the vendor's key id, the `fp_` token) are never the primary text;
 * the vendor's key id is kept in the tooltip. No character of the key is
 * stored, so none is shown.
 */
export function keyDisplay(key: { name?: string | null; keyId?: string | null; token?: string | null; product?: string | null }): KeyDisplay {
	const m = getMessage();
	const name = String(key.name || "").trim();
	const fingerprint = String(key.token || "").trim().match(ONE_TOKEN)?.[1] || "";
	return {
		primary: name || m.API_KEY_UNNAMED(String(key.product || "").trim()),
		secondary: fingerprint ? m.API_KEY_FINGERPRINT_SHORT(fingerprint) : m.API_KEY_FINGERPRINT_PENDING,
		title: m.API_KEY_IDENTITY_TITLE(String(key.keyId || "").trim()),
	};
}
