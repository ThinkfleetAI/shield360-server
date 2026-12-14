// SHIELD: Shield360 for Microsoft 365 (the Office add-in in /office-addin).
//
// Constants the middleware and the routes share. Kept free of imports so the
// edge middleware can read them.

/** Every route the add-in calls is under this prefix. */
export const OFFICE_ADDIN_API_PREFIX = "/api/office-addin/";

/**
 * A person's add-in sign-in token starts with this. The middleware lets such
 * a token through to /api/office-addin/* only, where the route checks it;
 * anywhere else it is an unknown Bearer key and is refused.
 */
export const OFFICE_ADDIN_TOKEN_PREFIX = "s360oa_";

/** The Office applications the add-in runs in, as the routes record them. */
export const OFFICE_ADDIN_HOSTS = ["word", "excel", "powerpoint", "outlook", "unknown"] as const;
export type OfficeAddinHost = (typeof OFFICE_ADDIN_HOSTS)[number];

/** Context hub tag that marks an approved company source for content checks. */
export const OFFICE_ADDIN_SOURCE_TAG = "approved-source";

/** Context hub tag that marks a procedure checklist the add-in shows. */
export const OFFICE_ADDIN_PROCEDURE_TAG = "procedure";

/** Whether a Bearer value is shaped like an add-in token (not proof it is one). */
export function looksLikeOfficeAddinToken(value: string): boolean {
	return /^s360oa_[A-Za-z0-9_-]{43}$/.test(value);
}
