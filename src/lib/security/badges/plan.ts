// SHIELD: "Secured by Shield360" badge — the plan check and the module gate.
//
//   paid plan   hosted: a live subscription above Free (not Free/Personal,
//               not trialing, not paused or cancelled); self-hosted: a licence
//               that verifies and is current (valid, expiring or in its
//               grace period). Anywhere else (an unlicensed build) there is no
//               plan to verify, so the check does not pass.
//   module      the badge is part of Security; an organisation that no longer
//               holds it gets "verification unavailable", whatever else
//               passes. Unreadable entitlements deny here: a public claim must
//               not rest on an answer we could not read.

const LICENCE_STATES_PAID = new Set(["valid", "expiring", "grace"]);

export async function onPaidPlan(organisationId: string): Promise<boolean> {
	const { licenseRequired } = await import("@/lib/licensing/required");
	if (licenseRequired()) {
		const { getLicenseStatus } = await import("@/lib/licensing/status");
		const status = await getLicenseStatus();
		return LICENCE_STATES_PAID.has(status.state);
	}
	const { usesBase316 } = await import("@/lib/base316/config");
	if (!usesBase316()) return false;
	const { planSnapshot } = await import("@/lib/base316/plan-record");
	const snapshot = await planSnapshot(organisationId);
	if (!snapshot) return false;
	if (snapshot.effectivePlan === "personal" || snapshot.saasTier === "free") return false;
	return snapshot.status === "active" || snapshot.status === "past_due";
}

export async function holdsSecurityModule(organisationId: string): Promise<boolean> {
	const { holdsModule } = await import("@/lib/modules/entitlements");
	return holdsModule(organisationId, "security", "deny");
}
