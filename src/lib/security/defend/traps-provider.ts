import prisma from "@/lib/prisma";
import type { ProviderScope, ProviderWindow, TrapProvider, TrapReading } from "@/lib/platform/ai-defense/providers";

// SHIELD: Defend traps — AI Defense's "traps" part: hits Defend's honeypots
// (in apps) and the agent gateway's fake tools reported over the window.
// LLM tripwires are level-4 hits, fake MCP tools and credentials the
// gateway's, and the tarpit the crumb trails followed (level 2). One bounded
// Postgres read of the environment's own trap-hit events.

const MAX_ROWS = 5000;

export function countTraps(rows: { reasons: string[]; count: number }[]): TrapReading {
	const out: TrapReading = { llmTripwires: 0, fakeMcpTools: 0, tarpit: 0 };
	for (const r of rows) {
		if (r.reasons.includes("trap:fake_mcp_tool") || r.reasons.includes("trap:fake_credential")) out.fakeMcpTools += r.count;
		else if (r.reasons.includes("level:4")) out.llmTripwires += r.count;
		else if (r.reasons.includes("level:2") || r.reasons.includes("level:3")) out.tarpit += r.count;
	}
	return out;
}

export async function readTraps(scope: ProviderScope, window: ProviderWindow): Promise<TrapReading> {
	const rows = await prisma.defendEvent.findMany({
		where: { databaseConfigId: scope.databaseConfigId, kind: "trap_hit", occurredAt: { gte: window.start, lte: window.end } },
		select: { reasons: true, count: true },
		take: MAX_ROWS,
	});
	return countTraps(rows);
}

export const defendTraps: TrapProvider = { available: true, read: readTraps };
