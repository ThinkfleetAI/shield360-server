// SHIELD: which ClickHouse database a config writes to, and who else writes there.
//
// A customer's telemetry is isolated by database: each project gets its own
// (shield360_t_<project>), and the trace tables carry no organisation column,
// so whoever has a config on a database can read everything in it. Two rules
// keep that true:
//
// 1. One database, one project. A config may not target a database another
//    project's config already targets — the platform's own included. Without
//    this, a config pointing at the platform database made a customer's
//    telemetry flow into, and be readable from, a database another
//    organisation also reads.
// 2. One config per project and environment. The header switches
//    environments, and keys are issued against the database that environment
//    uses; two configs in one environment made that choice invisible.

export type DatabaseTargetConfig = {
	id: string;
	name: string;
	projectId: string | null;
	environment: string | null;
	host: string;
	port: string | number;
	database: string;
};

export type DatabaseTargetConflict =
	| { kind: "other-project"; config: DatabaseTargetConfig }
	| { kind: "same-environment"; config: DatabaseTargetConfig };

const norm = (value: unknown) => String(value ?? "").trim().toLowerCase();
const envOf = (config: { environment: string | null }) => norm(config.environment) || "production";

/** The database a config writes to, as one comparable value. */
export function databaseTarget(config: Pick<DatabaseTargetConfig, "host" | "port" | "database">): string {
	// SHIELD: the scheme says how to connect, not which server; `https://h` and `h` are one target.
	const host = norm(config.host).replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/\/+$/, "");
	return `${host}:${norm(config.port)}/${norm(config.database)}`;
}

/**
 * The first rule a config being saved would break, or null. `existing` is
 * every other saved config; the one being edited is left out by id.
 */
export function findDatabaseTargetConflict(
	candidate: Omit<DatabaseTargetConfig, "id" | "name"> & { id?: string },
	existing: DatabaseTargetConfig[]
): DatabaseTargetConflict | null {
	const target = databaseTarget(candidate);
	const others = existing.filter((config) => config.id !== candidate.id);

	const shared = others.find((config) => databaseTarget(config) === target && config.projectId !== candidate.projectId);
	if (shared) return { kind: "other-project", config: shared };

	if (candidate.projectId) {
		const sibling = others.find(
			(config) => config.projectId === candidate.projectId && envOf(config) === envOf(candidate)
		);
		if (sibling) return { kind: "same-environment", config: sibling };
	}
	return null;
}

export type DatabaseTargetViolation =
	| { kind: "shared-database"; target: string; configs: DatabaseTargetConfig[] }
	| { kind: "duplicate-environment"; projectId: string; environment: string; configs: DatabaseTargetConfig[] };

/** Every place the saved configs already break a rule, for the startup audit. */
export function findDatabaseTargetViolations(configs: DatabaseTargetConfig[]): DatabaseTargetViolation[] {
	const violations: DatabaseTargetViolation[] = [];

	const byTarget = new Map<string, DatabaseTargetConfig[]>();
	for (const config of configs) {
		const key = databaseTarget(config);
		byTarget.set(key, [...(byTarget.get(key) ?? []), config]);
	}
	for (const [target, group] of Array.from(byTarget.entries())) {
		if (new Set(group.map((config) => config.projectId)).size > 1) {
			violations.push({ kind: "shared-database", target, configs: group });
		}
	}

	const byEnvironment = new Map<string, DatabaseTargetConfig[]>();
	for (const config of configs) {
		if (!config.projectId) continue;
		const key = `${config.projectId}\u0000${envOf(config)}`;
		byEnvironment.set(key, [...(byEnvironment.get(key) ?? []), config]);
	}
	for (const [key, group] of Array.from(byEnvironment.entries())) {
		if (group.length > 1) {
			const [projectId, environment] = key.split("\u0000");
			violations.push({ kind: "duplicate-environment", projectId, environment, configs: group });
		}
	}
	return violations;
}

/** One line per violation, naming configs by name and id, never by credentials. */
export function describeDatabaseTargetViolation(violation: DatabaseTargetViolation): string {
	const names = violation.configs.map((config) => `"${config.name}" (${config.id}, project ${config.projectId ?? "none"})`).join(", ");
	return violation.kind === "shared-database"
		? `Database ${violation.target} is targeted by more than one project: ${names}. Each project's telemetry must live in its own database.`
		: `Project ${violation.projectId} has more than one "${violation.environment}" database config: ${names}. Keys and the header switcher cannot tell them apart.`;
}
