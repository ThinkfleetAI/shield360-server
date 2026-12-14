import prisma from "@/lib/prisma";
import type { ClientTypeProvider, ClientTypeReading, ProviderScope, ProviderWindow } from "@/lib/platform/ai-defense/providers";

// SHIELD: client type — AI Defense's "AI attacking you" split, from what
// Defend classified in apps: the events Defend reported (blocks, challenges,
// trap hits, would-blocks) per client type over the window. One bounded
// Postgres group-by on the environment's own rows; no ClickHouse read.

const TYPES = ["human", "verified_agent", "unverified_automation", "suspected_ai_agent"] as const;

export async function readClientTypes(scope: ProviderScope, window: ProviderWindow): Promise<ClientTypeReading> {
	const rows = await prisma.defendEvent.groupBy({
		by: ["clientType"],
		where: { databaseConfigId: scope.databaseConfigId, occurredAt: { gte: window.start, lte: window.end } },
		_sum: { count: true },
	});
	const out: ClientTypeReading = { human: 0, verified_agent: 0, unverified_automation: 0, suspected_ai_agent: 0, unclassified: 0 };
	for (const r of rows) {
		const n = r._sum.count ?? 0;
		// SHIELD: AI attack agents — attack tools and agents are a kind of unverified automation.
		const type = r.clientType === "scanner" || r.clientType === "ai_attack_agent" ? "unverified_automation" : r.clientType;
		const t = (TYPES as readonly string[]).includes(type) ? (type as (typeof TYPES)[number]) : null;
		if (t) out[t] += n;
		else out.unclassified += n;
	}
	return out;
}

export const defendClientTypes: ClientTypeProvider = { available: true, read: readClientTypes };
