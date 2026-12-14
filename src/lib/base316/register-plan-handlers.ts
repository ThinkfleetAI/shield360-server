import { setMembershipHandler, setUpgradeHandler } from "@/lib/base316/webhook-events";
import { RETIRED_DATABASE_GRACE_DAYS } from "@/lib/base316/plans";
import { handleMemberAdded, handleMemberRemoved } from "@/lib/base316/membership";

// Wires the follow-ups a webhook event can trigger into the event processor:
// membership sync, and what an upgrade does to the tenant's database. Kept
// apart so webhook-events.ts does not import tenancy or organisation code.

let registered = false;

export function registerPlanHandlers() {
	if (registered) return;
	registered = true;
	setMembershipHandler("member_added", handleMemberAdded);
	setMembershipHandler("member_removed", handleMemberRemoved);
	// Personal -> Team/Enterprise: move the tenant databases to the paid
	// server. Started, not awaited: building a schema outlasts Base316's
	// delivery timeout, and a redelivery must not start a second move. The
	// daily plans job finishes anything this did not.
	setUpgradeHandler(async ({ organisationId }) => {
		void import("@/lib/tenancy/retarget")
			.then(({ retargetOrganisation }) => retargetOrganisation(organisationId, "paid", RETIRED_DATABASE_GRACE_DAYS))
			.catch(() => undefined);
	});
}

/** Test hook. */
export function resetPlanHandlers() {
	registered = false;
}
