// SHIELD: control status by framework — grouping and filtering for the screens.
//
// Pure, so the screens and their tests share it. A framework whose pack has
// groups (the NIST AI RMF: functions, each with categories) is shown function
// → category → controls, in pack order; one without is a single flat list.

import type { CheckStatus, ControlGroup, ControlStatusRow } from "./types";

export const EVIDENCE_BASES = ["observed", "attested_only"] as const;
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number];

export type ControlFilters = {
	status?: CheckStatus | "";
	/** A top-level group (NIST AI RMF function), e.g. `GOVERN`. */
	group?: string;
	evidence?: EvidenceBasis | "";
	/** Matched, case-insensitively, against the id, title and framework text. */
	search?: string;
};

/** The top-level group a control sits in: its group's parent, or the group itself when it has none. */
export function topGroupOf(control: Pick<ControlStatusRow, "group">, groups: ControlGroup[] = []): string | null {
	if (!control.group) return null;
	const group = groups.find((g) => g.id === control.group);
	return group?.parent ?? control.group;
}

export function filterControls(controls: ControlStatusRow[], filters: ControlFilters, groups: ControlGroup[] = []): ControlStatusRow[] {
	const q = (filters.search ?? "").trim().toLowerCase();
	return controls.filter((c) => {
		if (filters.status && c.status !== filters.status) return false;
		if (filters.group && topGroupOf(c, groups) !== filters.group) return false;
		if (filters.evidence === "attested_only" && !c.attestedOnly) return false;
		if (filters.evidence === "observed" && c.attestedOnly) return false;
		if (q && ![c.controlId, c.title, c.text ?? ""].some((v) => v.toLowerCase().includes(q))) return false;
		return true;
	});
}

export type ControlSection = {
	/** The top-level group (function); null for controls with no group. */
	top: ControlGroup | null;
	/** The group the controls sit in (category); null when it is the top level itself or there is none. */
	group: ControlGroup | null;
	controls: ControlStatusRow[];
};

/**
 * The controls in sections, in the order the pack lists its groups, then any
 * controls with no known group last. Empty sections are left out.
 */
export function sectionControls(controls: ControlStatusRow[], groups: ControlGroup[] = []): ControlSection[] {
	if (!groups.length) return controls.length ? [{ top: null, group: null, controls }] : [];
	const byId = new Map(groups.map((g) => [g.id, g]));
	const sections: ControlSection[] = [];
	for (const g of groups) {
		const rows = controls.filter((c) => c.group === g.id);
		if (!rows.length) continue;
		const top = g.parent ? byId.get(g.parent) ?? null : g;
		sections.push({ top, group: g.parent ? g : null, controls: rows });
	}
	const rest = controls.filter((c) => !c.group || !byId.has(c.group));
	if (rest.length) sections.push({ top: null, group: null, controls: rest });
	return sections;
}

/** The top-level groups (NIST AI RMF functions), for the filter. */
export const topGroups = (groups: ControlGroup[] = []) => groups.filter((g) => !g.parent);
