// SHIELD: environment-level evidence checks a control can declare.
import type { EvidenceCheckId } from "@/lib/platform/governance/controls/types";
import type {
	GovernanceFindingCategory,
	GovernancePolicyFramework,
	GovernanceSeverity,
} from "@/types/governance-report";

/**
 * One control mapping inside a policy pack.
 *
 * Add new rows to the pack file for your framework (e.g. `nist-ai-rmf.ts`).
 * The aggregator in `index.ts` loads every registered pack — no other
 * wiring is required beyond appending the pack to `POLICY_PACKS`.
 */
export type PolicyPackControl = {
	control_id: string;
	title: string;
	/** Finding categories that implicate this control when present. */
	finding_categories: GovernanceFindingCategory[];
	/**
	 * Optional floor: only match when at least one implicated finding
	 * is at this severity or higher (`info` < `minor` < `major` < `critical`).
	 */
	min_severity?: GovernanceSeverity;
	/** Short auditor-facing note (optional; surfaced on the control when set). */
	rationale?: string;
	/**
	 * SHIELD: environment-level evidence checks that back this control
	 * (governance/controls). Packs that predate them are mapped in
	 * `governance/controls/mapping.ts`.
	 */
	evidence_checks?: EvidenceCheckId[];
	/** SHIELD: the framework's own wording of the control, where it may be quoted (e.g. NIST AI RMF, a US Government work). */
	text?: string;
	/** SHIELD: the id of the group (e.g. NIST AI RMF category `GOVERN-1`) the control sits in; see `PolicyPack.groups`. */
	group?: string;
};

/** SHIELD: a heading controls are grouped under: a NIST AI RMF function (no parent) or category (parent: its function). */
export type PolicyPackGroup = { id: string; title: string; parent?: string };

/** SHIELD: the published document a pack's controls are taken from, cited in exports. */
export type PolicyPackSource = {
	title: string;
	publisher: string;
	document: string;
	version: string;
	/** yyyy-mm. */
	published: string;
	url: string;
	tables?: string;
};

export type PolicyPack = {
	/** Stable pack id (filesystem / docs), e.g. `nist-ai-rmf`. */
	id: string;
	framework: GovernancePolicyFramework;
	version: string;
	/**
	 * SHIELD: every control has a Statement of Applicability entry and an
	 * attestation check (governance/controls/soa.ts).
	 */
	attestable?: boolean;
	/**
	 * SHIELD: a draft/not-yet-final framework (e.g. a NIST initial public
	 * draft). Draft packs are kept OUT of the active `POLICY_PACKS` registry
	 * and surfaced via `DRAFT_POLICY_PACKS`, so they never affect live scoring,
	 * Statements of Applicability or evidence packages, and make no conformance
	 * claim until the source is finalized.
	 */
	draft?: boolean;
	/** SHIELD: where the controls' ids and wording come from. */
	source?: PolicyPackSource;
	/** SHIELD: the headings controls are grouped under, outermost first. */
	groups?: PolicyPackGroup[];
	controls: PolicyPackControl[];
};

/** Flattened entry used by the matcher (pack metadata + one control). */
export type PolicyPackEntry = PolicyPackControl & {
	framework: GovernancePolicyFramework;
	pack_id: string;
};

export const SEVERITY_RANK: Record<GovernanceSeverity, number> = {
	info: 0,
	minor: 1,
	major: 2,
	critical: 3,
};

export function definePolicyPack(pack: PolicyPack): PolicyPack {
	return pack;
}

export function flattenPolicyPack(pack: PolicyPack): PolicyPackEntry[] {
	return pack.controls.map((control) => ({
		...control,
		framework: pack.framework,
		pack_id: pack.id,
	}));
}
