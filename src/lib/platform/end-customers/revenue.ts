import prisma from "@/lib/prisma";
import { monthShares, type RevenueRow } from "./shared";

// SHIELD: cost per end customer — revenue per customer per month, for margin.
// One row per environment, customer and month. A row entered by hand or
// imported from CSV wins: a Base316 sync writes only months nobody entered.

/** Revenue rows for the months a window touches. */
export async function revenueForWindow(databaseConfigId: string, window: { start: Date; end: Date }): Promise<RevenueRow[]> {
	const months = monthShares(window).map((m) => m.month);
	if (!months.length) return [];
	const rows = await prisma.endCustomerRevenue.findMany({
		where: { databaseConfigId, month: { in: months } },
		select: { customerId: true, month: true, amount: true, currency: true, source: true },
	});
	return rows.map((row) => ({ ...row, amount: Number(row.amount) || 0 }));
}

/** The revenue recorded for a month, for the editor. */
export async function revenueForMonth(databaseConfigId: string, month: string) {
	return prisma.endCustomerRevenue.findMany({
		where: { databaseConfigId, month },
		select: { customerId: true, month: true, amount: true, currency: true, source: true, updatedAt: true },
		orderBy: { customerId: "asc" },
		take: 5000,
	});
}

/** Sets one customer's revenue for a month, by hand or from an import. */
export async function setRevenue(
	databaseConfigId: string,
	row: { customerId: string; month: string; amount: number; currency: string },
	source: "manual" | "csv",
	userId: string | null
) {
	const data = { amount: row.amount, currency: row.currency, source, updatedByUserId: userId };
	await prisma.endCustomerRevenue.upsert({
		where: { databaseConfigId_customerId_month: { databaseConfigId, customerId: row.customerId, month: row.month } },
		create: { databaseConfigId, customerId: row.customerId, month: row.month, ...data },
		update: data,
	});
}

/** Removes one customer's revenue for a month. */
export async function deleteRevenue(databaseConfigId: string, customerId: string, month: string): Promise<number> {
	const { count } = await prisma.endCustomerRevenue.deleteMany({ where: { databaseConfigId, customerId, month } });
	return count;
}

/**
 * Revenue read from a billing system. Months a person entered or imported are
 * left as they are; everything else is replaced.
 */
export async function setSyncedRevenue(databaseConfigId: string, rows: { customerId: string; month: string; amount: number; currency: string }[]): Promise<number> {
	let written = 0;
	for (const row of rows) {
		const existing = await prisma.endCustomerRevenue.findUnique({
			where: { databaseConfigId_customerId_month: { databaseConfigId, customerId: row.customerId, month: row.month } },
			select: { source: true },
		});
		if (existing && existing.source !== "base316") continue;
		const data = { amount: row.amount, currency: row.currency, source: "base316", updatedByUserId: null };
		await prisma.endCustomerRevenue.upsert({
			where: { databaseConfigId_customerId_month: { databaseConfigId, customerId: row.customerId, month: row.month } },
			create: { databaseConfigId, customerId: row.customerId, month: row.month, ...data },
			update: data,
		});
		written++;
	}
	return written;
}

/** Customer names from a billing connector, by every tenant id that stands for them. */
export async function customerNames(databaseConfigId: string): Promise<Map<string, string>> {
	const rows = await prisma.endCustomer.findMany({ where: { databaseConfigId }, select: { name: true, aliases: true }, take: 20_000 });
	const out = new Map<string, string>();
	for (const row of rows) {
		if (!row.name) continue;
		for (const alias of row.aliases || []) if (!out.has(alias)) out.set(alias, row.name);
	}
	return out;
}
