// SHIELD: AI Defense — what people miss: the detectors' findings, as the AI
// Defense command center and the alert inbox show them. Client-safe.
//
// Deterministic detectors find these; the LLM never decides whether one is
// real. A finding is raised as an alert (lib/alerts/emit.ts), where the
// existing AI investigator explains it when a person asks (or on its own,
// where the organization turned that on).

export const DETECTORS = ["credential_stuffing", "object_enumeration", "gradual_exfiltration", "new_endpoint", "new_destination", "route_drift"] as const;
export type DetectorId = (typeof DETECTORS)[number];

export type MissedSeverity = "critical" | "warning" | "info";

export type MissedFinding = {
	/** Stable for the same thing: the dedupe key of its alert. */
	fingerprint: string;
	detector: DetectorId;
	severity: MissedSeverity;
	/** What happened, where and how bad, in one plain sentence. */
	headline: string;
	/** Why it matters and what a person would miss without it. */
	why: string;
	/** The one next action. */
	nextStep: string;
	app: string;
	/** A route, a destination host or "sign-in"; never a person or a full address. */
	subject: string;
	evidence: { label: string; value: number }[];
	/** Where the evidence is: traces filtered to it, or the page that holds it. */
	evidenceHref: string;
	window: { start: string; end: string };
};

export type MissedThreatsView = {
	scannedAt: string | null;
	findings: MissedFinding[];
	/** Detectors that could not run on the last scan, with why. */
	unavailable: { detector: DetectorId; reason: "timeout" | "no_data" | "error" }[];
	headline: string;
};
