import { may, type CommandProject } from "@/lib/command/projects";
import { activeFindingsIn } from "@/lib/behavior/store";
import { BEHAVIOR_READ_ACCESS, BEHAVIOR_SECURITY_ACCESS } from "@/lib/behavior/scope";
import { SEVERITY_RANK, type CommandBehavior, type CommandBehaviorItem } from "@/lib/behavior/shared";

// SHIELD: behavior engine — the command view's panel: active findings across
// the projects the caller may read in their organisation (lib/command), worst
// and newest first. Only in projects where the caller's role allows the
// Telemetry hub; security findings only where it also allows runtime
// protection and the organisation holds Security. One Postgres read for all
// of them: findings are already stored per environment, nothing here reads
// ClickHouse.

export const COMMAND_BEHAVIOR_LIMIT = 50;
export const BEHAVIOR_SECTIONS = ["behavior"];

export async function getCommandBehavior(params: { projects: CommandProject[]; organisationHoldsSecurity: boolean; now?: Date }): Promise<CommandBehavior> {
	const now = params.now ?? new Date();
	const visible = params.projects.filter((p) => may(p, BEHAVIOR_READ_ACCESS));
	const source = new Map<string, { project: CommandProject; environment: string; security: boolean }>();
	for (const project of visible) {
		const security = params.organisationHoldsSecurity && may(project, BEHAVIOR_SECURITY_ACCESS);
		for (const s of project.sources) source.set(s.id, { project, environment: s.environment, security });
	}
	const findings = await activeFindingsIn(Array.from(source.keys()), (id) => source.get(id)?.security ?? false, COMMAND_BEHAVIOR_LIMIT + 1);
	const items: CommandBehaviorItem[] = [];
	for (const f of findings) {
		const where = source.get(f.databaseConfigId);
		if (!where) continue;
		items.push({ ...f, projectId: where.project.projectId, projectName: where.project.projectName, environment: where.environment });
	}
	items.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.lastSeenAt.localeCompare(a.lastSeenAt) || a.id.localeCompare(b.id));
	return {
		generatedAt: now.toISOString(),
		items: items.slice(0, COMMAND_BEHAVIOR_LIMIT),
		truncated: items.length > COMMAND_BEHAVIOR_LIMIT,
		visible: visible.length > 0,
		projects: params.projects.map((p) => ({
			projectId: p.projectId,
			projectName: p.projectName,
			environments: p.sources.length,
			status: "ok" as const,
			partial: false,
			restricted: may(p, BEHAVIOR_READ_ACCESS) ? [] : BEHAVIOR_SECTIONS,
		})),
	};
}
