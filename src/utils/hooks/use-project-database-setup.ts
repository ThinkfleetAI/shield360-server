"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import {
	fetchDatabaseConfigList,
	projectHasDatabaseConfig,
} from "@/helpers/client/database-config";
import {
	getDatabaseConfigList,
	getDatabaseConfigListIsLoading,
} from "@/selectors/database-config";
import {
	getCurrentOrganisation,
	getOrganisationIsLoading,
	getOrganisationList,
} from "@/selectors/organisation";
import {
	getCurrentProject,
	getProjectIsLoading,
	getProjectList,
} from "@/selectors/project";
import { useRootStore } from "@/store";

/** Signed in through Base316, i.e. the hosted SaaS. */
function useIsHostedSession(): boolean {
	const session = useSession()?.data as { base316Token?: string } | null | undefined;
	return Boolean(session?.base316Token);
}

export function useProjectDatabaseSetup() {
	const currentProject = useRootStore(getCurrentProject);
	const databaseConfigs = useRootStore(getDatabaseConfigList);
	const isDatabaseConfigLoading = useRootStore(getDatabaseConfigListIsLoading);

	// One attempt per project, so a deployment that does not provision — or a
	// project whose provisioning failed — is not asked again on every render.
	const provisionAttempted = useRef<string | null>(null);
	// SHIELD: plans — a free organisation's database is made here, on first
	// need, so the page can say it is being set up rather than look empty.
	// Shown only in the hosted SaaS (signed in through Base316), where the
	// route really provisions; elsewhere it answers at once and saying
	// "setting up" would only flicker.
	const [isProvisioning, setIsProvisioning] = useState(false);
	const hosted = useIsHostedSession();

	useEffect(() => {
		if (!currentProject?.id) {
			return;
		}

		void fetchDatabaseConfigList(() => {}, { projectId: currentProject.id });
	}, [currentProject?.id]);

	// A cloud tenant should never be asked to connect a database, including one
	// whose organisation predates automatic provisioning. The route answers
	// harmlessly in every other edition, where the connection really is the
	// operator's to make.
	useEffect(() => {
		const projectId = currentProject?.id;
		if (!projectId || isDatabaseConfigLoading || databaseConfigs === undefined) {
			return;
		}
		if (projectHasDatabaseConfig(databaseConfigs)) {
			return;
		}
		if (provisionAttempted.current === projectId) {
			return;
		}
		provisionAttempted.current = projectId;

		void (async () => {
			setIsProvisioning(true);
			try {
				// Optional chaining throughout: this runs inside an effect that
				// several pages mount, and a caller who has stubbed `fetch` for
				// their own reasons must not take the page down with a
				// TypeError on a request they never cared about.
				const response = await fetch("/api/tenancy/provision", { method: "POST" });
				const result = await response?.json?.();
				if (result?.provisioned) {
					void fetchDatabaseConfigList(() => {}, { projectId });
				}
			} catch {
				// Leaves the onboarding step showing, which is the honest
				// outcome: nothing was provisioned.
			} finally {
				setIsProvisioning(false);
			}
		})();
	}, [currentProject?.id, databaseConfigs, isDatabaseConfigLoading]);

	return {
		databaseConfigs,
		hasDbConfig: projectHasDatabaseConfig(databaseConfigs),
		isDatabaseConfigLoading,
		isProvisioning: hosted && isProvisioning,
		isDatabaseSetupLoading:
			isDatabaseConfigLoading ||
			(Boolean(currentProject?.id) && databaseConfigs === undefined),
	};
}

export function useWorkspaceSetup() {
	const currentOrg = useRootStore(getCurrentOrganisation);
	const organisationList = useRootStore(getOrganisationList);
	const isOrganisationLoading = useRootStore(getOrganisationIsLoading);
	const projects = useRootStore(getProjectList);
	const currentProject = useRootStore(getCurrentProject);
	const isProjectLoading = useRootStore(getProjectIsLoading);
	const { hasDbConfig, isDatabaseSetupLoading, isProvisioning } = useProjectDatabaseSetup();
	const hasProject = Boolean(currentProject?.id && (projects?.length || 0) > 0);
	const isSetupLoading =
		isOrganisationLoading ||
		organisationList === undefined ||
		isProjectLoading ||
		(Boolean(currentOrg?.id) && projects === undefined) ||
		isDatabaseSetupLoading;

	return {
		currentOrg,
		hasDbConfig,
		hasProject,
		isProvisioning,
		isSetupLoading,
	};
}
