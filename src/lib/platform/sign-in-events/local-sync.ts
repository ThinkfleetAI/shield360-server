import prisma from "@/lib/prisma";
import { normalizeLocalAuthEvent } from "./normalize";
import { writeSignInEvents } from "./sync";

/**
 * Syncs local Shield360 auth events (sign-in / sign-out) from Prisma into
 * the ClickHouse sign-in events table so they are analysed alongside
 * federated sign-ins from identity providers.
 */
export async function syncLocalAuthEvents(
	tenantId: string,
	organisationId: string,
	since: Date,
): Promise<{ count: number }> {
	const rows = await prisma.auditEvent.findMany({
		where: {
			organisationId,
			category: "auth",
			action: "auth.sign-in",
			createdAt: { gt: since },
		},
		orderBy: { createdAt: "asc" },
		take: 50_000,
		select: {
			id: true,
			createdAt: true,
			actorEmail: true,
			actorId: true,
			outcome: true,
			ip: true,
			userAgent: true,
			metadata: true,
		},
	});

	if (!rows.length) return { count: 0 };

	const events = rows.map((r) =>
		normalizeLocalAuthEvent(
			{ ...r, metadata: (r.metadata && typeof r.metadata === "object" ? r.metadata : {}) as Record<string, unknown> },
			tenantId,
		),
	);

	const count = await writeSignInEvents(tenantId, events);
	return { count };
}
