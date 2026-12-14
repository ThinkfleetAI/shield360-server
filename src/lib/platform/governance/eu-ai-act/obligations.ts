// SHIELD: EU AI Act — what each Article of the pack applies to.
//
// Pure. For each Article of policy-packs/eu-ai-act.ts: its chapter, the
// operator roles it binds, which systems bring it into play, and the date it
// applies from under Art. 113, as amended by Regulation (EU) 2026/1744 (the
// AI Omnibus, OJ 24 July 2026; later amending acts may move these dates).
// applicability.ts reads it to derive which Articles apply.

import type { EuRole } from "./types";

export const CHAPTERS = ["I", "II", "III", "IV", "V", "IX"] as const;
export type Chapter = (typeof CHAPTERS)[number];

/**
 * What brings an Article into play once the role matches:
 *   all                every organisation with the role
 *   hr_provider        a high-risk system the organisation provides
 *   hr_deployer        a high-risk system the organisation deploys
 *   hr_any             either of those, for the role that has one
 *   hr_provider_outside_eu  hr_provider, for a provider established outside the Union
 *   hr_annex_iii_deployer   a deployed high-risk Annex III system outside point 2 (Art. 86)
 *   fria               Art. 27(1): a deployed high-risk Annex III system outside point 2,
 *                      by a public body or public-service provider, or any 5(b)/(c) system
 *   registration       Art. 49: an Annex III system provided (high-risk, or concluded not
 *                      high-risk under Art. 6(3)), or a deployed one by a public body
 *   transparency       Art. 50: a system that interacts with people, generates synthetic
 *                      content, recognises emotions or categorises biometrically, or
 *                      produces deep fakes or public-interest text
 *   gpai, gpai_outside_eu, gpai_systemic   Chapter V, by the facts in the profile
 */
export type Scope =
	| "all"
	| "hr_provider"
	| "hr_deployer"
	| "hr_any"
	| "hr_provider_outside_eu"
	| "hr_annex_iii_deployer"
	| "fria"
	| "registration"
	| "transparency"
	| "gpai"
	| "gpai_outside_eu"
	| "gpai_systemic";

export type ObligationMeta = {
	chapter: Chapter;
	/** Any of these roles brings the Article into play. */
	roles: EuRole[];
	scope: Scope;
	/** yyyy-mm-dd, from Art. 113. */
	appliesFrom: string;
};

const GENERAL = "2026-08-02";
/**
 * Chapter III, Sections 1 to 3 (Articles 6 to 27) under Art. 113(c) as amended:
 * 2 December 2027 for Annex III systems. One date per Article, so this is the
 * earlier one; Annex I product systems follow on 2 August 2028. Sections 4 and
 * 5 (Art. 43 to 49), Art. 50, 72, 73 and 86 are not named there and keep the
 * general date.
 */
const HIGH_RISK = "2027-12-02";
const P = "provider" as const;
const D = "deployer" as const;

export const OBLIGATIONS: Record<string, ObligationMeta> = {
	"Art.4": { chapter: "I", roles: [P, D], scope: "all", appliesFrom: "2025-02-02" },
	"Art.5": { chapter: "II", roles: [P, D], scope: "all", appliesFrom: "2025-02-02" },
	// Art. 6(2) and Annex III from 2027-12-02; Art. 6(1) (Annex I products) from 2028-08-02.
	"Art.6": { chapter: "III", roles: [P, D, "importer", "distributor"], scope: "all", appliesFrom: HIGH_RISK },
	"Art.9": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.10": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.11": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.12": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.13": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.14": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.15": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.16": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.17": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.18": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.19": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.20": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.21": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: HIGH_RISK },
	"Art.22": { chapter: "III", roles: [P], scope: "hr_provider_outside_eu", appliesFrom: HIGH_RISK },
	"Art.23": { chapter: "III", roles: ["importer"], scope: "all", appliesFrom: HIGH_RISK },
	"Art.24": { chapter: "III", roles: ["distributor"], scope: "all", appliesFrom: HIGH_RISK },
	// A deployer, importer or distributor that rebrands, substantially modifies or repurposes a system becomes its provider.
	"Art.25": { chapter: "III", roles: [D, "importer", "distributor"], scope: "all", appliesFrom: HIGH_RISK },
	"Art.26": { chapter: "III", roles: [D], scope: "hr_deployer", appliesFrom: HIGH_RISK },
	"Art.27": { chapter: "III", roles: [D], scope: "fria", appliesFrom: HIGH_RISK },
	"Art.43": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: GENERAL },
	"Art.47": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: GENERAL },
	"Art.48": { chapter: "III", roles: [P], scope: "hr_provider", appliesFrom: GENERAL },
	"Art.49": { chapter: "III", roles: [P, D], scope: "registration", appliesFrom: GENERAL },
	"Art.50": { chapter: "IV", roles: [P, D], scope: "transparency", appliesFrom: GENERAL },
	"Art.53": { chapter: "V", roles: ["gpai_provider"], scope: "gpai", appliesFrom: "2025-08-02" },
	"Art.54": { chapter: "V", roles: ["gpai_provider"], scope: "gpai_outside_eu", appliesFrom: "2025-08-02" },
	"Art.55": { chapter: "V", roles: ["gpai_provider"], scope: "gpai_systemic", appliesFrom: "2025-08-02" },
	"Art.72": { chapter: "IX", roles: [P], scope: "hr_provider", appliesFrom: GENERAL },
	// Providers report (73(1)); a deployer reports where it cannot reach the provider (26(5)).
	"Art.73": { chapter: "IX", roles: [P, D], scope: "hr_any", appliesFrom: GENERAL },
	"Art.86": { chapter: "IX", roles: [D], scope: "hr_annex_iii_deployer", appliesFrom: GENERAL },
};
