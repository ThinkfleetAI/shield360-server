import "server-only";

import { getCurrentUser } from "@/lib/session";
import { getCurrentOrganisation, getCurrentProjectForOrganisation } from "@/lib/organisation";
import { getDBConfigByIdForUser } from "@/lib/db-config";
import type { QueryJobOwner } from "./store";

/**
 * The signed-in person and the organisation and project they are working in.
 * Null without a session (an API key cannot own a background query) or
 * without a current organisation.
 */
export async function currentQueryJobOwner(): Promise<QueryJobOwner | null> {
	try {
		const user = await getCurrentUser();
		if (!user?.id) return null;
		const organisation = await getCurrentOrganisation();
		if (!organisation?.id) return null;
		const project = await getCurrentProjectForOrganisation(organisation.id);
		return { organisationId: organisation.id, projectId: project?.id ?? null, userId: user.id };
	} catch {
		return null;
	}
}

/** Whether the person may still read the data source a job ran on. */
export async function ownerCanReadConfig(owner: QueryJobOwner, databaseConfigId: string): Promise<boolean> {
	try {
		const config = await getDBConfigByIdForUser({ id: databaseConfigId, userId: owner.userId });
		return !!config;
	} catch {
		return false;
	}
}
