import type { ModuleId } from "@/lib/modules/catalog";
import { modulesEnforced } from "@/lib/modules/entitlements";

// SHIELD: product modules — scheduled jobs that produce a module's data
// (detections, analyst findings, budget alerts, control snapshots, …) skip
// organisations that do not hold the module. Ingest and enforcement are never
// jobs of this kind: telemetry keeps arriving, so switching a module back on
// shows its history.
//
// One gate per job run: each organisation (and each database config's
// organisation) is asked once. Where modules are not sold nothing is read.
// When an organisation's modules cannot be read the job runs for it: a
// billing lookup must never silently stop protection.

export type ModuleJobGate = {
	/** Whether the job should do this organisation's work. */
	allows(organisationId: string | null | undefined): Promise<boolean>;
	/** The same, for the organisation that owns a database config. */
	allowsConfig(databaseConfigId: string | null | undefined): Promise<boolean>;
	/** Organisations skipped so far, for the job's summary. */
	skipped(): number;
};

const OPEN: ModuleJobGate = { allows: async () => true, allowsConfig: async () => true, skipped: () => 0 };

export function moduleJobGate(module: ModuleId): ModuleJobGate {
	if (!modulesEnforced()) return OPEN;
	const byOrganisation = new Map<string, Promise<boolean>>();
	const byConfig = new Map<string, Promise<string | null>>();
	const skippedOrganisations = new Set<string>();

	const allows = (organisationId: string | null | undefined): Promise<boolean> => {
		if (!organisationId) return Promise.resolve(true);
		let pending = byOrganisation.get(organisationId);
		if (!pending) {
			pending = import("@/lib/modules/entitlements")
				.then(({ holdsModule }) => holdsModule(organisationId, module, "allow"))
				.catch(() => true)
				.then((held) => {
					if (!held) skippedOrganisations.add(organisationId);
					return held;
				});
			byOrganisation.set(organisationId, pending);
		}
		return pending;
	};

	const organisationOf = (databaseConfigId: string): Promise<string | null> => {
		let pending = byConfig.get(databaseConfigId);
		if (!pending) {
			pending = import("@/lib/prisma")
				.then(({ default: prisma }) =>
					prisma.databaseConfig.findUnique({
						where: { id: databaseConfigId },
						select: { project: { select: { organisationId: true } } },
					})
				)
				.then((config) => config?.project?.organisationId ?? null)
				.catch(() => null);
			byConfig.set(databaseConfigId, pending);
		}
		return pending;
	};

	return {
		allows,
		allowsConfig: async (databaseConfigId) => (databaseConfigId ? allows(await organisationOf(databaseConfigId)) : true),
		skipped: () => skippedOrganisations.size,
	};
}
