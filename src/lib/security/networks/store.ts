import prisma from "@/lib/prisma";
import { cached } from "@/lib/platform/command-center/cache";
import { infraCidrs, OUR_NETWORK_LIMITS, type OurNetwork } from "@/lib/security/networks/shared";

// SHIELD: our networks — an organization's named networks (organisation_networks).
// Every read and write names the organization; nothing in a request names one.
// The live map reads them through a 60 s cache per organization.

const CACHE_MS = 60_000;

export async function listNetworks(organisationId: string): Promise<OurNetwork[]> {
	const rows = await prisma.organisationNetwork.findMany({ where: { organisationId }, orderBy: [{ name: "asc" }, { cidr: "asc" }], take: OUR_NETWORK_LIMITS.entries, select: { id: true, name: true, cidr: true } });
	return rows.map((r) => ({ id: r.id, name: r.name, cidr: r.cidr }));
}

/** Adds (or renames) one network; "full" at the limit. */
export async function addNetwork(organisationId: string, userId: string | null, name: string, cidr: string): Promise<OurNetwork | "full"> {
	const existing = await prisma.organisationNetwork.findUnique({ where: { organisationId_cidr: { organisationId, cidr } }, select: { id: true } });
	if (!existing && (await prisma.organisationNetwork.count({ where: { organisationId } })) >= OUR_NETWORK_LIMITS.entries) return "full";
	const row = await prisma.organisationNetwork.upsert({
		where: { organisationId_cidr: { organisationId, cidr } },
		create: { organisationId, name, cidr, createdByUserId: userId },
		update: { name },
		select: { id: true, name: true, cidr: true },
	});
	forget(organisationId);
	return row;
}

/** Removes one network of this organization; null when it is not one of its own. */
export async function removeNetwork(organisationId: string, id: string): Promise<OurNetwork | null> {
	const row = await prisma.organisationNetwork.findFirst({ where: { id, organisationId }, select: { id: true, name: true, cidr: true } });
	if (!row) return null;
	await prisma.organisationNetwork.deleteMany({ where: { id: row.id, organisationId } });
	forget(organisationId);
	return row;
}

const generation = new Map<string, number>();
const forget = (organisationId: string) => generation.set(organisationId, (generation.get(organisationId) ?? 0) + 1);

/** The organization's networks and Shield360's infrastructure, for the live map (the viewer's address is added per request). */
export async function oursFor(organisationId: string, now = Date.now()): Promise<{ networks: OurNetwork[]; infra: string[] }> {
	const networks = await cached(`${organisationId}|ournets|${generation.get(organisationId) ?? 0}`, CACHE_MS, () => listNetworks(organisationId), now).catch(() => [] as OurNetwork[]);
	return { networks, infra: infraCidrs(process.env.SHIELD360_INFRA_CIDRS) };
}
