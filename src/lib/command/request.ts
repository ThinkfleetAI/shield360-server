import getMessage from "@/constants/messages";
import { allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { commandProjects, isProjectIdShape, type CommandProject } from "@/lib/command/projects";
import { DEFAULT_COMMAND_WINDOW, isCommandWindow, type CommandWindow } from "@/lib/command/shared";

// SHIELD: Command — what both summary routes do before reading: check the
// query, place the caller and work out which projects they may read.
//
// The route's permission and module checks (withRouteAccess) have already
// passed. Signed-in people only: an API key is bound to one environment and
// these routes read many. `?project=` narrows the answer to one project, which
// must be one the caller may read in their current organisation; any other id
// (another organisation's, one that does not exist, one they are not a member
// of) gets the same refusal, so the answer never says which exist.

export const COMMAND_HEADERS = { "Cache-Control": "private, no-store" } as const;

export type CommandRequest = {
	principal: Principal & { organisationId: string };
	window: CommandWindow;
	/** The project filter, when one was given. */
	projectId: string | null;
	projects: CommandProject[];
};

const refuse = (status: number, err: string) => Response.json({ err }, { status, headers: COMMAND_HEADERS });

export async function commandRequest(request: Request): Promise<[Response, null] | [null, CommandRequest]> {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const window = params.get("window") ?? DEFAULT_COMMAND_WINDOW;
	if (!isCommandWindow(window)) return [refuse(400, m.COMMAND_ERROR_INVALID_WINDOW), null];
	const rawProject = params.get("project");
	if (rawProject !== null && !isProjectIdShape(rawProject)) return [refuse(400, m.COMMAND_ERROR_INVALID_PROJECT), null];

	const principal = await currentPrincipal(request);
	if (!principal) return [refuse(401, m.UNAUTHORIZED_USER), null];
	if (!principal.organisationId) return [refuse(403, m.NO_ORGANISATION_SELECTED), null];
	if (principal.kind !== "user") return [refuse(403, m.COMMAND_ERROR_SESSION_REQUIRED), null];

	const all = await commandProjects(principal.userId, principal.organisationId);
	const projects = rawProject === null ? all : all.filter((p) => p.projectId === rawProject);
	if (rawProject !== null && !projects.length) return [refuse(403, m.COMMAND_ERROR_PROJECT_NOT_ALLOWED), null];
	return [null, { principal: principal as CommandRequest["principal"], window, projectId: rawProject, projects }];
}

/** Whether the caller's organisation role may view alerts (organisation-wide alerts belong to no project). */
export const mayViewOrganisationAlerts = (principal: Principal) => allowsOrganisationWide(principal, "alerts.read");
