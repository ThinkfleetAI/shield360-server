// SHIELD: activity provenance — the fixed vocabularies, safe to import from
// client code (no database, no crypto).

// SHIELD: "openshell" — an NVIDIA OpenShell sandbox's policy decision.
export const PROVENANCE_SOURCES = ["coding_agent", "sdk", "gateway", "proxy", "openshell"] as const;
export type ProvenanceSource = (typeof PROVENANCE_SOURCES)[number];

export const PROVENANCE_RESULTS = ["success", "failure", "denied", "unknown"] as const;
export type ProvenanceResult = (typeof PROVENANCE_RESULTS)[number];

export const POLICY_DECISIONS = ["none", "allow", "warn", "redact", "block"] as const;
export type PolicyDecision = (typeof POLICY_DECISIONS)[number];

/** SHIELD: the tombstone reason for a seq reserved on the chain whose record could not be stored. */
export const WRITE_FAILED_REASON = "write_failed";
