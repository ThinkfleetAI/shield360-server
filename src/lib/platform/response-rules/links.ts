// SHIELD: response rules — the page's path, on its own so the menus import nothing else.
// SHIELD: one rules engine — response rules are triggered rules of Security → Rules:
// the Rules tab with the Triggered filter (/security/response-rules and the old
// ?tab=responses address both lead here).
export const RESPONSE_RULES_PATH = "/security/rules?trigger=threshold";
/** The path response rules had as a page of their own; it redirects to RESPONSE_RULES_PATH. */
export const LEGACY_RESPONSE_RULES_PATH = "/security/response-rules";
