/**
 * SHIELD: external APIs — the prices an admin set for paid API hosts, one per
 * host and project. Every read and write is scoped by the caller's current
 * project (never one named in a request), so a host priced in one project is
 * never seen or changed from another.
 */
import prisma from "@/lib/prisma";
import type { HostPrice, PriceUnit } from "./shared";

export const MAX_PRICES_PER_PROJECT = 500;

const toPrice = (row: { host: string; price: number; unit: string; note: string; updatedAt: Date }): HostPrice => ({
	host: row.host,
	price: row.price,
	unit: row.unit === "1k" ? "1k" : "call",
	note: row.note,
	updatedAt: row.updatedAt.toISOString(),
});

export async function listHostPrices(projectId: string): Promise<HostPrice[]> {
	const rows = await prisma.externalApiPrice.findMany({
		where: { projectId },
		orderBy: { host: "asc" },
		take: MAX_PRICES_PER_PROJECT,
		select: { host: true, price: true, unit: true, note: true, updatedAt: true },
	});
	return rows.map(toPrice);
}

export class PriceLimitError extends Error {}

export async function setHostPrice(
	scope: { organisationId: string; projectId: string; userId: string },
	value: { host: string; price: number; unit: PriceUnit; note: string }
): Promise<HostPrice> {
	const existing = await prisma.externalApiPrice.findUnique({ where: { projectId_host: { projectId: scope.projectId, host: value.host } }, select: { id: true } });
	if (!existing && (await prisma.externalApiPrice.count({ where: { projectId: scope.projectId } })) >= MAX_PRICES_PER_PROJECT) throw new PriceLimitError();
	const data = { price: value.price, unit: value.unit, note: value.note, updatedByUserId: scope.userId };
	const row = await prisma.externalApiPrice.upsert({
		where: { projectId_host: { projectId: scope.projectId, host: value.host } },
		create: { organisationId: scope.organisationId, projectId: scope.projectId, host: value.host, ...data },
		update: data,
		select: { host: true, price: true, unit: true, note: true, updatedAt: true },
	});
	return toPrice(row);
}

/** Removes the project's price for the host; false when there was none. */
export async function clearHostPrice(projectId: string, host: string): Promise<boolean> {
	const { count } = await prisma.externalApiPrice.deleteMany({ where: { projectId, host } });
	return count > 0;
}
