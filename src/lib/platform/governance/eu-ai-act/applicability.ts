// SHIELD: EU AI Act — which Articles apply, derived.
//
// Pure. From the organisation's roles (the profile) and each AI system's
// classification, every Article of the pack is applicable, not applicable
// (with the reason, which the Statement of Applicability shows), or unknown:
// no profile yet, or a system that would decide it is still unclassified.
// Nothing is derived from an empty profile, and a person's own decision in
// the Statement of Applicability always wins (controls/evaluate.ts).

import getMessage from "@/constants/messages";
import { OBLIGATIONS, type ObligationMeta } from "./obligations";
import {
	annexIiiOutsidePoint2,
	deploys,
	derogated,
	provides,
	TRANSPARENCY_ITEMS,
	type DerivedApplicability,
	type EuProfile,
	type EuRole,
	type EuSystem,
} from "./types";

export type SystemFacts = Pick<EuSystem, "riskClass" | "systemRole" | "annexIiiArea" | "creditOrInsurance" | "transparency">;

const roleList = (roles: readonly EuRole[]) => {
	const m = getMessage();
	return roles.map((r) => m.EU_ROLE_LABELS[r] || r).join(", ");
};

/** Whether any Art. 50 trigger is set on the system. */
export const transparencyTriggered = (s: Pick<EuSystem, "transparency">) => TRANSPARENCY_ITEMS.some((i) => s.transparency?.[i.trigger] === true);

const isHighRisk = (s: SystemFacts) => s.riskClass === "high_risk";

/** A high-risk system the organisation provides. */
export const providedHighRisk = (s: SystemFacts) => isHighRisk(s) && provides(s);
/** A high-risk system the organisation deploys. */
export const deployedHighRisk = (s: SystemFacts) => isHighRisk(s) && deploys(s);

/** Art. 27(1): a deployed high-risk Annex III system (not point 2), by a public body or public-service provider, or a point 5(b)/(c) system. */
export const friaRequired = (profile: Pick<EuProfile, "publicBody" | "roles">, s: SystemFacts) =>
	profile.roles.includes("deployer") && deployedHighRisk(s) && annexIiiOutsidePoint2(s) && (profile.publicBody || s.creditOrInsurance);

/** Art. 49: an Annex III system provided (high-risk, or concluded not high-risk under 6(3)), or deployed by a public body (not point 2). */
export const registrationRequired = (profile: Pick<EuProfile, "publicBody" | "roles">, s: SystemFacts) =>
	(profile.roles.includes("provider") && provides(s) && !!s.annexIiiArea && (isHighRisk(s) || derogated(s))) ||
	(profile.roles.includes("deployer") && profile.publicBody && deployedHighRisk(s) && annexIiiOutsidePoint2(s));

/** Systems matching `match`; applicable when any does, unknown while any is unclassified, else not applicable. */
function bySystems(systems: SystemFacts[], match: (s: SystemFacts) => boolean, yes: (n: number) => string, no: string): DerivedApplicability {
	const m = getMessage();
	const found = systems.filter(match).length;
	if (found) return { applicable: true, reason: yes(found) };
	const unclassified = systems.filter((s) => s.riskClass === "unclassified").length;
	if (unclassified) return { applicable: null, reason: m.EU_DERIVE_UNCLASSIFIED(unclassified) };
	return { applicable: false, reason: no };
}

export function deriveOne(meta: ObligationMeta, profile: EuProfile, systems: SystemFacts[]): DerivedApplicability {
	const m = getMessage();
	if (!profile.configured) return { applicable: null, reason: m.EU_DERIVE_NO_PROFILE };
	const held = meta.roles.filter((r) => profile.roles.includes(r));
	if (!held.length) return { applicable: false, reason: m.EU_DERIVE_ROLE(roleList(meta.roles), profile.roles.length ? roleList(profile.roles) : m.EU_ROLE_NONE) };
	const provider = profile.roles.includes("provider");
	const deployer = profile.roles.includes("deployer");
	const provided = providedHighRisk;
	const deployed = deployedHighRisk;
	switch (meta.scope) {
		case "all":
			return { applicable: true, reason: m.EU_DERIVE_ROLE_HELD(roleList(held)) };
		case "hr_provider":
			return bySystems(systems, provided, m.EU_DERIVE_HR_PROVIDED, m.EU_DERIVE_NO_HR_PROVIDED);
		case "hr_deployer":
			return bySystems(systems, deployed, m.EU_DERIVE_HR_DEPLOYED, m.EU_DERIVE_NO_HR_DEPLOYED);
		case "hr_any":
			return bySystems(systems, (s) => (provider && provided(s)) || (deployer && deployed(s)), m.EU_DERIVE_HR_ANY, m.EU_DERIVE_NO_HR_ANY);
		case "hr_provider_outside_eu":
			if (!profile.outsideEu) return { applicable: false, reason: m.EU_DERIVE_IN_EU };
			return bySystems(systems, provided, m.EU_DERIVE_HR_PROVIDED, m.EU_DERIVE_NO_HR_PROVIDED);
		case "hr_annex_iii_deployer":
			return bySystems(systems, (s) => deployed(s) && annexIiiOutsidePoint2(s), m.EU_DERIVE_ANNEX_III_DEPLOYED, m.EU_DERIVE_NO_ANNEX_III_DEPLOYED);
		case "fria":
			return bySystems(systems, (s) => friaRequired(profile, s), m.EU_DERIVE_FRIA, m.EU_DERIVE_NO_FRIA);
		case "registration":
			return bySystems(systems, (s) => registrationRequired(profile, s), m.EU_DERIVE_REGISTRATION, m.EU_DERIVE_NO_REGISTRATION);
		case "transparency":
			return bySystems(systems, (s) => transparencyTriggered(s), m.EU_DERIVE_TRANSPARENCY, m.EU_DERIVE_NO_TRANSPARENCY);
		case "gpai":
			return { applicable: true, reason: m.EU_DERIVE_ROLE_HELD(roleList(held)) };
		case "gpai_outside_eu":
			return profile.outsideEu ? { applicable: true, reason: m.EU_DERIVE_OUTSIDE_EU } : { applicable: false, reason: m.EU_DERIVE_IN_EU };
		case "gpai_systemic":
			return profile.gpaiSystemicRisk ? { applicable: true, reason: m.EU_DERIVE_SYSTEMIC } : { applicable: false, reason: m.EU_DERIVE_NOT_SYSTEMIC };
	}
	return { applicable: null, reason: m.EU_DERIVE_NO_PROFILE };
}

/** Every Article of the pack, by control id. Retired or rejected systems are left out by the caller. */
export function deriveApplicability(profile: EuProfile, systems: SystemFacts[]): Record<string, DerivedApplicability> {
	const out: Record<string, DerivedApplicability> = {};
	for (const [id, meta] of Object.entries(OBLIGATIONS)) out[id] = deriveOne(meta, profile, systems);
	return out;
}
