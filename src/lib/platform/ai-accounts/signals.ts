import { listAccountIdentities, type AccountRow } from "./read";

// SHIELD: AI account identity — the counts governance reads (the risk
// register's scan, the ISO 42001 evidence checks, the evidence package).
// Counts, tools and plan tiers only; never who or which machine.

export type AccountSignal = {
	tool: string;
	kind: "personal" | "other_org";
	readings: number;
	people: number;
	machines: number;
	plans: string[];
	first: string | null;
	last: string | null;
};

export function accountSignals(rows: readonly Pick<AccountRow, "tool" | "kind" | "userName" | "hostName" | "planTier" | "firstSeenAt" | "lastSeenAt">[]): AccountSignal[] {
	const groups = new Map<string, { signal: AccountSignal; people: Set<string>; machines: Set<string>; plans: Set<string> }>();
	for (const row of rows) {
		if (row.kind !== "personal" && row.kind !== "other_org") continue;
		const key = `${row.tool}\u0000${row.kind}`;
		const g = groups.get(key) ?? {
			signal: { tool: row.tool, kind: row.kind, readings: 0, people: 0, machines: 0, plans: [], first: null, last: null },
			people: new Set<string>(),
			machines: new Set<string>(),
			plans: new Set<string>(),
		};
		g.signal.readings++;
		g.people.add(row.userName.toLowerCase());
		g.machines.add(row.hostName.toLowerCase());
		if (row.planTier) g.plans.add(row.planTier);
		if (!g.signal.first || row.firstSeenAt < g.signal.first) g.signal.first = row.firstSeenAt;
		if (!g.signal.last || row.lastSeenAt > g.signal.last) g.signal.last = row.lastSeenAt;
		groups.set(key, g);
	}
	return Array.from(groups.values())
		.map((g) => ({ ...g.signal, people: g.people.size, machines: g.machines.size, plans: Array.from(g.plans).sort() }))
		.sort((a, b) => a.tool.localeCompare(b.tool) || a.kind.localeCompare(b.kind));
}

/** Readings of one environment, without spend (governance does not price them). */
export async function readAccountRows(tenantId: string): Promise<AccountRow[]> {
	// Nothing is decrypted: governance reads counts, never identifiers.
	return listAccountIdentities(tenantId, {}, { decrypt: () => "", spend: async () => new Map() });
}

export async function readAccountSignals(tenantId: string): Promise<AccountSignal[]> {
	return accountSignals(await readAccountRows(tenantId));
}
