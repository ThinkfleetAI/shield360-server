"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import getMessage from "@/constants/messages";
import { fetchDatabaseConfigList, projectHasDatabaseConfig } from "@/helpers/client/database-config";
import { getDatabaseConfigList, getDatabaseConfigListIsLoading } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { useWorkspaceSetup } from "@/utils/hooks/use-project-database-setup";

// SHIELD: plans — a free organisation's database is made on first need. Until
// the current project has one, a page that reads telemetry can only show "No
// database configuration is selected", so in the hosted SaaS such a page shows
// the setup in its place: the database is made there (useWorkspaceSetup) and
// the page appears once it exists. SHIELD: landing — this was Home's job, and
// the gate sent every such page to Home; Home is gone (the Security command
// center is the main page, and an organization without Security lands
// elsewhere), so the setup runs wherever the person is. Only one setup panel
// is ever mounted, and the pages below that run their own setup (chat) are
// exempt, so two requests cannot race to create two databases.

/** Pages that work, or explain themselves, without the project's database. */
const WORKS_WITHOUT_DATABASE = /^\/(onboarding|getting-started|chat|settings|portal)(\/|$)/;

export function needsWorkspaceSetup({
	hosted,
	pathname,
	projectId,
	databaseConfigs,
	isLoading,
}: {
	hosted: boolean;
	pathname: string | null;
	projectId: string | undefined;
	databaseConfigs: unknown;
	isLoading: boolean;
}): boolean {
	if (!hosted || !pathname || !projectId) return false;
	if (WORKS_WITHOUT_DATABASE.test(pathname)) return false;
	if (isLoading || databaseConfigs === undefined) return false;
	return !projectHasDatabaseConfig(databaseConfigs as unknown[] | null);
}

/**
 * Whether the setup stays in the page's place. Once shown, it stays while the
 * list reloads (the setup itself reloads it), so the page and the setup never
 * take turns: each turn would mount the setup, and its read, again.
 */
export function keepsWorkspaceSetup(input: Parameters<typeof needsWorkspaceSetup>[0] & { showing: boolean }): boolean {
	if (needsWorkspaceSetup(input)) return true;
	if (!input.showing || !input.hosted || !input.pathname || !input.projectId || WORKS_WITHOUT_DATABASE.test(input.pathname)) return false;
	return !projectHasDatabaseConfig(input.databaseConfigs as unknown[] | null);
}

/** The setup in a page's place: makes the database, says so, and says what to do when it could not. */
export function WorkspaceSetupPanel() {
	const m = getMessage();
	const { isProvisioning, isSetupLoading } = useWorkspaceSetup();
	return (
		<div className="flex flex-1 items-center justify-center p-8" data-testid="workspace-setup-panel">
			<p role="status" className="max-w-md text-center text-sm text-stone-500 dark:text-stone-400">
				{isProvisioning || isSetupLoading ? m.WORKSPACE_SETTING_UP : m.WORKSPACE_SETUP_PENDING}
			</p>
		</div>
	);
}

export default function WorkspaceSetupGate({ children }: { children: React.ReactNode }) {
	const session = useSession()?.data as { base316Token?: string } | null | undefined;
	const hosted = Boolean(session?.base316Token);
	const pathname = usePathname();
	const currentProject = useRootStore(getCurrentProject);
	const databaseConfigs = useRootStore(getDatabaseConfigList);
	const isLoading = useRootStore(getDatabaseConfigListIsLoading);

	useEffect(() => {
		if (!hosted || !currentProject?.id || databaseConfigs !== undefined) return;
		void fetchDatabaseConfigList(() => {}, { projectId: currentProject.id });
	}, [hosted, currentProject?.id, databaseConfigs]);

	const showing = useRef(false);
	const setup = keepsWorkspaceSetup({
		hosted,
		pathname,
		projectId: currentProject?.id,
		databaseConfigs,
		isLoading,
		showing: showing.current,
	});
	showing.current = setup;

	return setup ? <WorkspaceSetupPanel /> : <>{children}</>;
}
