import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { MACHINE_KEY, PERSON_KEY, type Pseudonymiser, type SubjectType } from "./privacy";

// Who the tenant is known to have, so the analyst can pseudonymise a name
// wherever it turns up — an alert's free-text title or body, a tool result —
// and not only where a field says "this is a person".
//
// Read for the run's database config from what Shield360 already holds:
//
//   collector   user and host names seen in the last 30 days (ClickHouse)
//   devices     enrolled machines and the accounts they were enrolled from
//   seats       subscription seats: the user name and its display name
//   inventory   AI inventory owners and business owners
//   alerts      person and machine attributes of the organisation's recent alerts
//
// Each source is read on its own and a failure is logged and skipped. The
// pseudonymiser bounds what it learns (MAX_ROSTER_SPELLINGS).

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 30;
const MAX_PER_SOURCE = 2_000;

export type RosterEntry = { type: SubjectType; key: string; spellings?: string[] };

async function attempt<T>(source: string, read: () => Promise<T[]>): Promise<T[]> {
	try {
		return await read();
	} catch (err) {
		consoleLog(`AI analyst roster source ${source} skipped: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`);
		return [];
	}
}

function fromAttributes(attributes: unknown): RosterEntry[] {
	if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) return [];
	const out: RosterEntry[] = [];
	for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
		if (typeof value !== "string" || !value.trim()) continue;
		if (PERSON_KEY.test(key)) out.push({ type: "person", key: value });
		else if (MACHINE_KEY.test(key)) out.push({ type: "machine", key: value });
	}
	return out;
}

export async function loadRoster(organisationId: string, databaseConfigId: string, now = new Date()): Promise<RosterEntry[]> {
	const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
	const [collector, devices, seats, inventory, alerts] = await Promise.all([
		attempt("collector", async () => {
			const { getVisibilityOptions } = await import("@/lib/platform/collector/queries");
			const options = await getVisibilityOptions({ start: since, end: now }, databaseConfigId);
			return [
				...options.people.slice(0, MAX_PER_SOURCE).map((key): RosterEntry => ({ type: "person", key })),
				...options.machines.slice(0, MAX_PER_SOURCE).map((key): RosterEntry => ({ type: "machine", key })),
			];
		}),
		attempt("devices", async () =>
			(
				await prisma.collectorDevice.findMany({ where: { databaseConfigId }, select: { username: true, hostname: true }, take: MAX_PER_SOURCE })
			).flatMap((d): RosterEntry[] => [
				...(d.username ? [{ type: "person" as const, key: d.username }] : []),
				...(d.hostname ? [{ type: "machine" as const, key: d.hostname }] : []),
			])
		),
		attempt("seats", async () =>
			(
				await prisma.subscriptionSeat.findMany({
					where: { subscription: { databaseConfigId } },
					select: { userName: true, displayName: true },
					take: MAX_PER_SOURCE,
				})
			).map((s): RosterEntry => ({ type: "person", key: s.userName, spellings: s.displayName ? [s.displayName] : [] }))
		),
		attempt("inventory", async () =>
			(
				await prisma.aiInventoryRecord.findMany({ where: { databaseConfigId }, select: { owner: true, businessOwner: true }, take: MAX_PER_SOURCE })
			).flatMap((r): RosterEntry[] => [r.owner, r.businessOwner].filter((v) => v && v.trim()).map((key) => ({ type: "person", key })))
		),
		attempt("alerts", async () =>
			(
				await prisma.alertEvent.findMany({
					where: { organisationId, firedAt: { gte: since } },
					select: { attributes: true },
					orderBy: { firedAt: "desc" },
					take: 500,
				})
			).flatMap((a) => fromAttributes(a.attributes))
		),
	]);
	// People before machines, and the alert's own neighbourhood first, so a cap cuts the least likely.
	return [...alerts, ...seats, ...devices, ...inventory, ...collector].filter((e) => typeof e.key === "string" && e.key.trim().length >= 3);
}

/** Teaches a run's pseudonymiser the tenant's roster. */
export function learnRoster(p: Pseudonymiser, roster: RosterEntry[]): void {
	for (const entry of roster) p.learn(entry.type, entry.key, entry.spellings);
}
