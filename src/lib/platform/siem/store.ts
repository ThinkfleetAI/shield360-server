import prisma from "@/lib/prisma";
import {
	decryptSecrets,
	encryptSecrets,
	newExternalId,
	toView,
	type DestinationInput,
	type DestinationPatch,
	type Settings,
} from "@/lib/platform/siem/config";
import type { SiemDestinationType, SiemDestinationView } from "@/lib/platform/siem/types";

// Destinations, always read and written inside the caller's organisation and
// current project. An organisation-wide destination is visible from any of
// its projects; a project destination only from its own. Anything else is
// "not found", so ids from another organisation reveal nothing.

export type SiemContext = {
	organisationId: string;
	/** The caller's current project. */
	projectId: string | null;
	userId: string;
};

const DESTINATION_ID = /^[a-z0-9]{10,40}$/;
export const isValidDestinationId = (id: unknown): id is string => typeof id === "string" && DESTINATION_ID.test(id);

/** Who is asking, in which organisation and project. Null when neither resolves. */
export async function resolveSiemContext(request?: Request): Promise<SiemContext | null> {
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return null;
	const organisationId = principal.organisationId;

	if (principal.kind === "api_key") {
		// SHIELD: the verified key binding, never the header alone.
		const { getVerifiedApiKeyDatabaseConfigId } = await import("@/helpers/server/api-key-binding");
		const configId = await getVerifiedApiKeyDatabaseConfigId(request);
		const config = configId
			? await prisma.databaseConfig.findFirst({ where: { id: configId, project: { organisationId } }, select: { projectId: true } })
			: null;
		return { organisationId, projectId: config?.projectId || null, userId: principal.userId };
	}

	const { getCurrentProjectForOrganisation } = await import("@/lib/organisation");
	const project = await getCurrentProjectForOrganisation(organisationId).catch(() => null);
	return { organisationId, projectId: project?.id || null, userId: principal.userId };
}

/** Rows this context may see. */
function visible(ctx: SiemContext) {
	return {
		organisationId: ctx.organisationId,
		OR: [{ projectId: null }, ...(ctx.projectId ? [{ projectId: ctx.projectId }] : [])],
	};
}

export async function listDestinations(ctx: SiemContext): Promise<SiemDestinationView[]> {
	const rows = await prisma.siemDestination.findMany({ where: visible(ctx), orderBy: { createdAt: "asc" } });
	return rows.map((row) => toView(row));
}

export async function findDestination(ctx: SiemContext, id: string) {
	if (!isValidDestinationId(id)) return null;
	return prisma.siemDestination.findFirst({ where: { id, ...visible(ctx) } });
}

export async function createDestination(ctx: SiemContext, input: DestinationInput): Promise<SiemDestinationView> {
	if (input.scope === "project" && !ctx.projectId) throw new Error("No current project for a project destination.");
	const settings: Settings = { ...input.settings };
	if (input.type === "s3") settings.externalId = newExternalId(ctx.organisationId);
	const row = await prisma.siemDestination.create({
		data: {
			organisationId: ctx.organisationId,
			projectId: input.scope === "project" ? ctx.projectId : null,
			name: input.name,
			type: input.type,
			settings,
			credentials: encryptSecrets(input.secrets),
			categories: input.categories,
			startFrom: input.backfillFrom || new Date(),
			createdByUserId: ctx.userId,
		},
	});
	return toView(row);
}

/** The stored settings and secrets, for validating a change against. */
export function storedConfig(row: { type: string; settings: unknown; credentials: string | null }) {
	return {
		type: row.type as SiemDestinationType,
		settings: (row.settings && typeof row.settings === "object" ? row.settings : {}) as Settings,
		secrets: decryptSecrets(row.credentials),
	};
}

export async function updateDestination(ctx: SiemContext, id: string, patch: DestinationPatch): Promise<SiemDestinationView | null> {
	const existing = await findDestination(ctx, id);
	if (!existing) return null;
	const row = await prisma.siemDestination.update({
		where: { id: existing.id },
		data: {
			...(patch.name !== undefined ? { name: patch.name } : {}),
			...(patch.categories !== undefined ? { categories: patch.categories } : {}),
			...(patch.settings !== undefined ? { settings: patch.settings } : {}),
			...(patch.secrets !== undefined ? { credentials: encryptSecrets(patch.secrets) } : {}),
			...(patch.paused !== undefined
				? // Resuming clears any backoff so delivery starts on the next run.
					{ paused: patch.paused, ...(patch.paused ? {} : { nextAttemptAt: null }) }
				: {}),
			// A changed configuration deserves a prompt retry.
			...(patch.settings !== undefined || patch.secrets !== undefined ? { nextAttemptAt: null, consecutiveFailures: 0 } : {}),
		},
	});
	return toView(row);
}

/** Replays from `from`: every stream starts again there on the next run. */
export async function backfillDestination(ctx: SiemContext, id: string, from: Date): Promise<SiemDestinationView | null> {
	const existing = await findDestination(ctx, id);
	if (!existing) return null;
	const row = await prisma.siemDestination.update({
		where: { id: existing.id },
		data: { startFrom: from, cursors: {}, nextAttemptAt: null, consecutiveFailures: 0, lagSeconds: null },
	});
	return toView(row);
}

export async function deleteDestination(ctx: SiemContext, id: string): Promise<boolean> {
	const existing = await findDestination(ctx, id);
	if (!existing) return false;
	await prisma.siemDestination.delete({ where: { id: existing.id } });
	return true;
}

/** For the home overview: how many destinations there are, and how many are failing. */
export async function destinationSummary(ctx: Pick<SiemContext, "organisationId" | "projectId">) {
	const where = visible({ ...ctx, userId: "" });
	const [total, failing] = await Promise.all([
		prisma.siemDestination.count({ where }),
		prisma.siemDestination.count({ where: { ...where, paused: false, consecutiveFailures: { gt: 0 } } }),
	]);
	return { total, failing };
}
