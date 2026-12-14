// SHIELD: activity provenance — whether it is recorded.
//
// Two levels decide it. Safe to import anywhere (no database).
//
//   1. The deployment's kill switch, PROVENANCE_ENABLED. Set to false (or 0,
//      off, no) it stops recording for every organisation: nothing is
//      assembled, no sink is registered, nothing touches a chain head,
//      verification reports "disabled" rather than a broken chain, and the
//      controls check reports "not enabled" rather than a gap. Unset or any
//      other value, the organisation's setting decides.
//   2. The organisation's setting (ProvenanceSetting, read with the content
//      policy at ingest). An organisation created since the setting arrived
//      has no row and records by default. One that existed before was given a
//      row with `enabled` null by the migration, and keeps what the
//      deployment did for it then — recording only where PROVENANCE_ENABLED
//      was true or 1 — until an administrator chooses.
//
// What a record holds is already minimised before it is assembled: the
// action's text only under Data retention's "Actions (tokenized)" (on by
// default), with every credential replaced by a keyed token, personal data
// masked and the length capped (tokenize.ts); prompts, responses and tool
// results are never part of a record.

const OFF = new Set(["false", "0", "off", "no"]);
const ON = new Set(["true", "1", "on", "yes"]);

function flag(): string {
	return String(process.env.PROVENANCE_ENABLED ?? "")
		.trim()
		.toLowerCase();
}

/** The deployment's kill switch: false only when PROVENANCE_ENABLED is set to false, 0, off or no. */
export function provenanceEnabled(): boolean {
	return !OFF.has(flag());
}

/**
 * What an organisation that existed before the per-organisation setting
 * follows until an administrator chooses: the deployment's old default, which
 * recorded only when PROVENANCE_ENABLED was true or 1.
 */
export function provenanceLegacyDefault(): boolean {
	return ON.has(flag());
}

export type ProvenanceSettingRow = { enabled: boolean | null } | null | undefined;

/** Where an organisation's answer comes from. */
export type ProvenanceSettingSource = "deployment_off" | "default" | "legacy" | "organisation";

/** Whether an organisation records provenance, and why. Pure. */
export function resolveProvenanceSetting(row: ProvenanceSettingRow): { enabled: boolean; source: ProvenanceSettingSource } {
	if (!provenanceEnabled()) return { enabled: false, source: "deployment_off" };
	if (!row) return { enabled: true, source: "default" };
	if (row.enabled === null || row.enabled === undefined) return { enabled: provenanceLegacyDefault(), source: "legacy" };
	return { enabled: row.enabled, source: "organisation" };
}
