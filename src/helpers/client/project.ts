import { useRootStore } from "@/store";
import { ProjectWithMeta } from "@/types/store/project";
import { getData, postData } from "@/utils/api";
import asaw from "@/utils/asaw";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import { CLIENT_EVENTS } from "@/constants/events";
import posthog from "posthog-js";
import { changeActiveDatabaseConfig, fetchDatabaseConfigList, pingActiveDatabaseConfig } from "./database-config";
// SHIELD: Command — opening an event in its own environment.
import { DEFAULT_ENVIRONMENT, environmentStorageKey } from "@/lib/tenancy/active-environment";

const inFlightProjectListRequests = new Map<string, Promise<ProjectWithMeta[]>>();

export const fetchProjectList = async (organisationId?: string) => {
	const currentOrgId =
		organisationId || useRootStore.getState().organisation.current?.id;

	if (!currentOrgId) {
		useRootStore.getState().project.setList([]);
		return [];
	}

	const inFlight = inFlightProjectListRequests.get(currentOrgId);
	if (inFlight) return inFlight;

	useRootStore.getState().project.setIsLoading(true);
	const request = (async () => {
		const [err, data] = await asaw(
			getData({
				url: `/api/organisation/${currentOrgId}/projects`,
				method: "GET",
			})
		);

		if (err || !Array.isArray(data)) {
			useRootStore.getState().project.setIsLoading(false);
			useRootStore.getState().project.setList([]);
			return [];
		}

		useRootStore.getState().project.setList(data);
		posthog?.capture(CLIENT_EVENTS.PROJECT_LIST, {
			organisation_id: currentOrgId,
			count: data.length,
		});
		return data as ProjectWithMeta[];
	})();

	inFlightProjectListRequests.set(currentOrgId, request);
	try {
		return await request;
	} finally {
		inFlightProjectListRequests.delete(currentOrgId);
	}
};

export const changeActiveProject = async (
	projectId: string,
	successCb?: () => void
) => {
	const messages = getMessage();
	const currentOrgId = useRootStore.getState().organisation.current?.id;

	if (!currentOrgId) return;

	const [err, data] = await asaw(
		postData({
			url: `/api/organisation/${currentOrgId}/projects/current/${projectId}`,
			data: {},
		})
	);

	if (err || data?.err) {
		toast.error(err || data?.err || messages.PROJECT_SWITCH_FAILED, {
			id: "project-switch",
		});
		return;
	}

	const nextProject = useRootStore
		.getState()
		.project.list?.find((project) => project.id === projectId);
	if (nextProject) {
		useRootStore.getState().project.setCurrent(nextProject);
	}

	posthog?.group("project", projectId);
	posthog?.capture(CLIENT_EVENTS.PROJECT_SWITCHED, {
		organisation_id: currentOrgId,
		project_id: projectId,
	});

	await fetchDatabaseConfigList(() => {});
	await pingActiveDatabaseConfig();
	successCb?.();
};

/**
 * SHIELD: Command — open something where it happened: its project, then its
 * environment (the header's per-project choice, which picks the database
 * every request uses), then its database config marked current, the way the
 * header's environment switcher does. The server checks the caller may use
 * the project and the config on each call; `open` runs only when every step
 * succeeded, so nothing opens against the wrong database.
 */
export const openInProjectEnvironment = async (
	target: { projectId: string; environment: string; databaseConfigId: string },
	open: () => void
) => {
	const environment = target.environment.trim().toLowerCase() || DEFAULT_ENVIRONMENT;
	const inEnvironment = async () => {
		try {
			window.localStorage.setItem(environmentStorageKey(target.projectId), environment);
		} catch {
			// Storage may be blocked; the store still carries the choice for this tab.
		}
		useRootStore.getState().project.setCurrentEnvironment(environment);
		window.dispatchEvent(new CustomEvent("shield360:environment-changed", { detail: { environment } }));
		let switched = false;
		await changeActiveDatabaseConfig(target.databaseConfigId, () => {
			switched = true;
		}, { silent: true });
		if (switched) open();
	};
	if (useRootStore.getState().project.current?.id === target.projectId) {
		await inEnvironment();
		return;
	}
	let moved = false;
	await changeActiveProject(target.projectId, () => {
		moved = true;
	});
	if (moved) await inEnvironment();
};
