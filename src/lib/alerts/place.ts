import prisma from "@/lib/prisma";

// Where a feature's alert belongs when all it knows is the tenant (the
// database config) it was working for: that config's project and organisation.

export type AlertPlace = {
	organisationId: string;
	projectId?: string;
	databaseConfigId: string;
};

/** The organisation and project of a database config, or null when it has none or cannot be read. */
export async function alertPlaceOfTenant(tenantId: string): Promise<AlertPlace | null> {
	const config = await prisma.databaseConfig
		.findUnique({
			where: { id: tenantId },
			select: { projectId: true, project: { select: { organisationId: true } } },
		})
		.catch(() => null);
	const organisationId = config?.project?.organisationId;
	if (!organisationId) return null;
	return { organisationId, projectId: config?.projectId || undefined, databaseConfigId: tenantId };
}

/**
 * One segment of a dedupe key: separators and anything unusual replaced, so
 * segments stay unambiguous, and clipped so the key stays under emit's limit.
 */
export function dedupePart(value: unknown, max = 64): string {
	const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
	const clean = text.replace(/[^A-Za-z0-9_.@/-]/g, "_").slice(0, max);
	return clean || "-";
}
