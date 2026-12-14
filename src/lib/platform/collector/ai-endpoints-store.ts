import prisma from "@/lib/prisma";
import { type AiEndpoint, aiEndpointsFromStored } from "@/lib/platform/collector/ai-endpoints";

// SHIELD: the organisation's own cloud AI endpoints, per environment (database
// config), like the collector policy they ride beside. See ai-endpoints.ts.

/** This environment's endpoints, or none when it has not set any. */
export async function getAiEndpoints(databaseConfigId: string): Promise<AiEndpoint[]> {
	const row = await prisma.collectorAiEndpoints.findUnique({ where: { databaseConfigId }, select: { hosts: true } });
	return aiEndpointsFromStored(row?.hosts);
}

/** Replaces this environment's endpoints with an already-validated list. */
export async function saveAiEndpoints(databaseConfigId: string, endpoints: AiEndpoint[], userId: string): Promise<AiEndpoint[]> {
	const hosts = JSON.stringify(endpoints.map((e) => e.host));
	const row = await prisma.collectorAiEndpoints.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, hosts, updatedByUserId: userId },
		update: { hosts, updatedByUserId: userId },
		select: { hosts: true },
	});
	return aiEndpointsFromStored(row.hosts);
}
