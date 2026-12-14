import { usesBase316 } from "@/lib/base316/config";
import { ensureCustomer } from "@/lib/base316/customers";
import { createPlanRecord } from "@/lib/base316/plan-record";
import { linkBase316Tenant } from "@/lib/base316/membership";

// What the hosted SaaS sets up beside a new organisation: its billing account
// in Base316, its plan record (Personal until Base316 says it has paid), and
// its Base316 tenant — whose team membership is mirrored into Shield360 — with
// the creator in it.
//
// Never throws: an organisation that exists without these is a billing
// problem to put right, not a reason to fail the person creating it. A
// missing plan record is filled from Base316 the first time it is needed.

export async function setUpHostedOrganisation(organisation: {
	id: string;
	name: string;
	email?: string | null;
	creatorBase316UserId?: string | null;
}): Promise<void> {
	if (!usesBase316()) return;
	await ensureCustomer(organisation);
	try {
		await createPlanRecord(organisation.id, "personal");
	} catch (error) {
		console.error(
			`Plan record for organization ${organisation.id} was not created: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	const creatorBase316UserId =
		organisation.creatorBase316UserId ??
		(await (await import("@/lib/base316/session-user")).currentBase316UserId());
	await linkBase316Tenant({ organisationId: organisation.id, name: organisation.name, creatorBase316UserId });
}
