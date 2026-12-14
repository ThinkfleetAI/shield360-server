import getMessage from "@/constants/messages";
import { SavedViewError, readSavedViewJson, savedViewScope, type SavedViewScope } from "@/lib/platform/saved-views/scope";
import { DASHBOARD_LIMITS, newPanelId, parsePanel, placeBelow, type DashboardDefinition } from "@/lib/query-dashboards/definition";
import { QueryDashboardError, isQueryDashboardError } from "@/lib/query-dashboards/errors";
import { starterDashboard } from "@/lib/query-dashboards/starters";
import { appendQueryPanel, createQueryDashboard, deleteQueryDashboard, getQueryDashboard, listQueryDashboards, updateQueryDashboard } from "@/lib/query-dashboards/store";
import { validateDefinition, validatePanel } from "@/lib/query-dashboards/validate";
import { isWorkspaceId, WORKSPACES, type WorkspaceId } from "@/lib/workspaces/catalog";
import { consoleLog } from "@/utils/log";

// SHIELD: query dashboards — the HTTP side.
//
// The route wrappers check the dashboard permission first (dashboard.read,
// .create, .update, .delete: the same keys as the existing dashboards). Then,
// for every request:
//   1. the body is JSON (else 400) and the workspace it names is one of the four;
//   2. the environment is the caller's own (saved-views/scope.ts: their
//      session's database config, in a project of their organization);
//   3. the caller holds that workspace (their role, groups and the plan, the
//      same decision module enforcement makes), else 403;
//   4. a dashboard is read and written only within that environment and
//      workspace, so another organization's or workspace's id is 404;
//   5. a definition goes through the query engine's own validator (validate.ts)
//      before it is saved, and a bad one is a 400 naming the panel.
// Panels may read any source: whether a viewer can read it is the engine's
// decision when the panel loads (lib/query/access.ts).

const NO_STORE = { "Cache-Control": "private, no-store" };
const ID = /^[A-Za-z0-9_-]{1,64}$/;

type Caller = { scope: SavedViewScope; principal: Record<string, unknown> & { permissions: Iterable<string> } };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: NO_STORE });

function errorResponse(err: unknown): Response {
	if (isQueryDashboardError(err)) return json({ err: err.message, code: err.code, ...(err.panel ? { panel: err.panel } : {}) }, err.status);
	if (err instanceof SavedViewError) return json({ err: err.message }, err.status);
	consoleLog(`Query dashboard request failed: ${err instanceof Error ? err.name : "error"}`);
	return json({ err: getMessage().QD_FAILED }, 500);
}

/** Whether the caller holds a workspace: any of its modules passes their role view, workspaces and the plan. */
export async function holdsWorkspace(principal: unknown, workspace: WorkspaceId): Promise<boolean> {
	const { refuseModuleForCaller } = await import("@/lib/modules/enforcement");
	for (const moduleId of WORKSPACES[workspace].modules) {
		if (!(await refuseModuleForCaller(moduleId, principal as never))) return true;
	}
	return false;
}

async function allowsKey(principal: Caller["principal"], key: string): Promise<boolean> {
	const { allowsOrganisationWide } = await import("@/lib/rbac/permissions");
	const { PERMISSION_ALIASES, normalisePermission } = await import("@/lib/rbac/catalog");
	const wanted = PERMISSION_ALIASES[normalisePermission(key)] || [key];
	return wanted.every((k) => allowsOrganisationWide({ permissions: principal.permissions } as never, k));
}

function workspaceOf(value: unknown): WorkspaceId {
	if (!isWorkspaceId(value)) throw new QueryDashboardError(400, "malformed", getMessage().QD_WORKSPACE_REQUIRED);
	return value;
}

function checkId(id: string): void {
	if (!ID.test(id)) throw new QueryDashboardError(400, "malformed", getMessage().QD_MALFORMED);
}

async function callerIn(request: Request, workspace: WorkspaceId): Promise<Caller> {
	const scope = await savedViewScope(request);
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = (await currentPrincipal(request)) as Caller["principal"] | null;
	if (!principal) throw new SavedViewError(getMessage().UNAUTHORIZED_USER, 401);
	if (!(await holdsWorkspace(principal, workspace))) throw new QueryDashboardError(403, "workspace", getMessage().QD_WORKSPACE_REFUSED);
	return { scope, principal };
}

async function bodyOf(request: Request): Promise<Record<string, unknown>> {
	const body = await readSavedViewJson(request);
	if (!body) throw new QueryDashboardError(400, "malformed", getMessage().QD_MALFORMED);
	return body;
}

function textField(value: unknown, max: number, required: boolean): string {
	const m = getMessage();
	if (value === undefined || value === null) {
		if (required) throw new QueryDashboardError(400, "malformed", m.QD_TITLE_REQUIRED);
		return "";
	}
	if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new QueryDashboardError(400, "malformed", m.QD_TEXT_INVALID(max));
	const trimmed = value.trim();
	if (required && !trimmed) throw new QueryDashboardError(400, "malformed", m.QD_TITLE_REQUIRED);
	return trimmed;
}

const workspaceParam = (request: Request) => new URL(request.url).searchParams.get("workspace");

/** GET /api/query-dashboards?workspace= — the workspace's dashboards, and what the caller may do with them. */
export async function handleList(request: Request): Promise<Response> {
	try {
		const workspace = workspaceOf(workspaceParam(request));
		const { scope, principal } = await callerIn(request, workspace);
		const [dashboards, canCreate, canEdit, canDelete] = await Promise.all([
			listQueryDashboards(scope, workspace),
			allowsKey(principal, "dashboard.create"),
			allowsKey(principal, "dashboard.update"),
			allowsKey(principal, "dashboard.delete"),
		]);
		return json({ data: { dashboards, canCreate, canEdit, canDelete } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/query-dashboards — { workspace, title, description?, definition? } or { workspace, starter: true }. */
export async function handleCreate(request: Request): Promise<Response> {
	try {
		const body = await bodyOf(request);
		const workspace = workspaceOf(body.workspace);
		const { scope } = await callerIn(request, workspace);
		if (body.starter === true) {
			const starter = starterDashboard(workspace);
			const definition = validateDefinition(starter.definition);
			return json({ data: await createQueryDashboard(scope, workspace, { title: starter.title, description: starter.description, definition, starter: true }) }, 201);
		}
		const title = textField(body.title, DASHBOARD_LIMITS.title, true);
		const description = textField(body.description, DASHBOARD_LIMITS.description, false);
		const definition = validateDefinition(body.definition);
		return json({ data: await createQueryDashboard(scope, workspace, { title, description, definition }) }, 201);
	} catch (err) {
		return errorResponse(err);
	}
}

/** GET /api/query-dashboards/{id}?workspace= */
export async function handleGet(request: Request, id: string): Promise<Response> {
	try {
		checkId(id);
		const workspace = workspaceOf(workspaceParam(request));
		const { scope, principal } = await callerIn(request, workspace);
		const [dashboard, canEdit, canDelete] = await Promise.all([getQueryDashboard(scope, workspace, id), allowsKey(principal, "dashboard.update"), allowsKey(principal, "dashboard.delete")]);
		return json({ data: { dashboard, canEdit, canDelete } });
	} catch (err) {
		return errorResponse(err);
	}
}

/** PUT /api/query-dashboards/{id} — { workspace, title, description, definition, version }. */
export async function handleUpdate(request: Request, id: string): Promise<Response> {
	try {
		checkId(id);
		const body = await bodyOf(request);
		const workspace = workspaceOf(body.workspace);
		const { scope } = await callerIn(request, workspace);
		const baseVersion = body.version;
		if (typeof baseVersion !== "number" || !Number.isInteger(baseVersion) || baseVersion < 1) throw new QueryDashboardError(400, "malformed", getMessage().QD_VERSION_REQUIRED);
		const title = textField(body.title, DASHBOARD_LIMITS.title, true);
		const description = textField(body.description, DASHBOARD_LIMITS.description, false);
		const definition = validateDefinition(body.definition);
		return json({ data: await updateQueryDashboard(scope, workspace, id, { title, description, definition, baseVersion }) });
	} catch (err) {
		return errorResponse(err);
	}
}

/** POST /api/query-dashboards/{id}/panels — { workspace, panel }: add one panel below the others. */
export async function handleAppendPanel(request: Request, id: string): Promise<Response> {
	try {
		checkId(id);
		const body = await bodyOf(request);
		const workspace = workspaceOf(body.workspace);
		const { scope } = await callerIn(request, workspace);
		const raw = body.panel && typeof body.panel === "object" ? (body.panel as Record<string, unknown>) : null;
		if (!raw) throw new QueryDashboardError(400, "malformed", getMessage().QD_PANEL_INVALID);
		// The grid position is the dashboard's to choose: below what is there.
		const panel = parsePanel({ ...raw, grid: { x: 0, y: 0, w: 6, h: 9 } });
		const place = (current: DashboardDefinition): DashboardDefinition => {
			if (current.panels.length >= DASHBOARD_LIMITS.panels) throw new QueryDashboardError(400, "limit", getMessage().QD_TOO_MANY_PANELS(DASHBOARD_LIMITS.panels));
			const ids = new Set(current.panels.map((p) => p.id));
			const placed = { ...panel, id: ids.has(panel.id) ? newPanelId(ids) : panel.id, grid: placeBelow(current.panels, panel.grid.w, panel.grid.h) };
			validatePanel(placed, current);
			return validateDefinition({ ...current, panels: [...current.panels, placed] });
		};
		return json({ data: await appendQueryPanel(scope, workspace, id, place) });
	} catch (err) {
		return errorResponse(err);
	}
}

/** DELETE /api/query-dashboards/{id}?workspace= */
export async function handleDelete(request: Request, id: string): Promise<Response> {
	try {
		checkId(id);
		const workspace = workspaceOf(workspaceParam(request));
		const { scope } = await callerIn(request, workspace);
		return json({ data: await deleteQueryDashboard(scope, workspace, id) });
	} catch (err) {
		return errorResponse(err);
	}
}
