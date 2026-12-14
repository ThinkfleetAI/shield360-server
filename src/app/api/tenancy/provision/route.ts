import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/session";
import {
	getCurrentOrganisation,
	getCurrentProjectForOrganisation,
} from "@/lib/organisation";
import { autoProvisionsTenants, tryProvisionTenantDatabase } from "@/lib/tenancy/provision";
import { withDemoReadOnly } from "@/lib/demo/read-only";

/**
 * Give the current project a ClickHouse database if it has none.
 *
 * Organisations created before this existed have no config, and their people
 * would otherwise sit on the onboarding screen being asked to connect a
 * database they do not own. Idempotent, so the onboarding page can simply call
 * it: a project that already has one gets its existing config back.
 *
 * Does nothing outside the cloud edition, where connecting a database is the
 * operator's own decision.
 */
async function handlePost() {
	if (!autoProvisionsTenants()) {
		return NextResponse.json({ provisioned: false, reason: "not-cloud-edition" });
	}

	const user = await getCurrentUser();
	if (!user?.id) {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	const organisation = await getCurrentOrganisation();
	if (!organisation?.id) {
		return NextResponse.json({ provisioned: false, reason: "no-organisation" });
	}

	const project = await getCurrentProjectForOrganisation(organisation.id);
	if (!project?.id) {
		return NextResponse.json({ provisioned: false, reason: "no-project" });
	}

	const result = await tryProvisionTenantDatabase({
		projectId: project.id,
		userId: user.id,
	});

	return NextResponse.json(result);
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
