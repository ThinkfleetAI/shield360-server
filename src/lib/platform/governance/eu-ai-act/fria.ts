// SHIELD: EU AI Act Art. 27 — when an impact assessment is a complete
// fundamental rights impact assessment.
//
// Pure. The impact assessment carries the FRIA's elements; Art. 27(1) asks
// for (a) the deployer's processes the system is used in, (b) the period and
// frequency of use, (c) the categories of people affected, (d) the specific
// risks of harm to them, (e) the human oversight measures and (f) the
// measures if the risks materialise, with internal governance and complaint
// mechanisms; Art. 27(3) asks that the market surveillance authority is
// notified of the results.

export type FriaFields = {
	context: string;
	friaUsage: string;
	affectedGroups: string[];
	harms: unknown;
	fundamentalRights: string[];
	oversight: string | null;
	friaGovernance: string;
	friaNotification: string;
};

/** The Art. 27 elements still missing, by field name, in the Article's order. */
export function friaMissing(a: FriaFields): string[] {
	const missing: string[] = [];
	if (!a.context.trim()) missing.push("context");
	if (!a.friaUsage.trim()) missing.push("friaUsage");
	if (!a.affectedGroups.length) missing.push("affectedGroups");
	if (!Array.isArray(a.harms) || !a.harms.length) missing.push("harms");
	if (!a.fundamentalRights.length) missing.push("fundamentalRights");
	if (!a.oversight) missing.push("oversight");
	if (!a.friaGovernance.trim()) missing.push("friaGovernance");
	if (!a.friaNotification.trim()) missing.push("friaNotification");
	return missing;
}
