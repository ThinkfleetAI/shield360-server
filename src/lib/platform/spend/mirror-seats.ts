import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { planDefaults } from "@/lib/platform/collector/subscription-catalog";
import { DIRECTORY_PEOPLE_TABLE, DIRECTORY_USER_MAP_TABLE } from "@/lib/platform/identity/table-details";
import type { SeatRow } from "./types";

// Vendor seats as subscriptions.
//
// The estimate on the Costs page covers usage with the subscriptions a person
// entered by hand. The seat vendors (Copilot, Cursor, ChatGPT Enterprise)
// already tell a connector exactly who holds a seat and what it costs, so a
// seat the connector knows about should not have to be typed in again before
// the estimate counts it. Each sync keeps one subscription per vendor product
// in step with the vendor's list: seats appear when the vendor assigns them
// and are released when the vendor removes them. A subscription made this way
// is marked, so the page can say where it came from and a person's own
// entries are never touched.
//
// The vendor knows people by email or login; the collector by user name. The
// directory ties the two. Without a directory match the email's local part
// is used, which is the same guess the person pages make and is reported as
// one.

export type MirrorOutcome = {
	subscriptions: number;
	assigned: number;
	released: number;
	/** Seats whose holder could only be guessed from the email's local part. */
	guessed: number;
};

type Product = { vendor: string; plan: string };

/** Vendor product strings as the syncers write them → catalog vendor and plan. */
export function catalogFor(product: string): Product | null {
	const p = product.toLowerCase();
	// SHIELD: Microsoft 365 Copilot seats (m365-copilot connector).
	if (p.startsWith("microsoft 365 copilot")) return { vendor: "microsoft", plan: "m365-copilot" };
	if (p.startsWith("copilot")) return { vendor: "github", plan: p.includes("enterprise") ? "copilot-enterprise" : "copilot-business" };
	if (p.startsWith("cursor") && !p.includes("usage")) return { vendor: "cursor", plan: "cursor-teams" };
	if (p.startsWith("chatgpt")) return { vendor: "openai", plan: "chatgpt-enterprise" };
	return null;
}

/** The collector user name for a vendor identity, from the directory, or a guess from the email. */
export function resolveUserName(identity: string, directory: Map<string, string>): { userName: string; guessed: boolean } | null {
	const key = identity.trim().toLowerCase();
	if (!key) return null;
	const known = directory.get(key);
	if (known) return { userName: known, guessed: false };
	const local = key.includes("@") ? key.split("@")[0] : key;
	return local ? { userName: local, guessed: true } : null;
}

export async function directoryOf(tenantId: string): Promise<Map<string, string>> {
	const out = new Map<string, string>();
	const t = tenantPredicate(tenantId);
	const { data, err } = await dataCollector(
		{
			query: `SELECT m.user_name AS user_name, lower(m.upn) AS upn, lower(p.email) AS email
				FROM ${DIRECTORY_USER_MAP_TABLE} AS m FINAL
				LEFT JOIN (SELECT connector_id, external_id, email FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${t}) AS p
					ON p.connector_id = m.connector_id AND p.external_id = m.external_id
				WHERE m.${t}`,
		},
		"query",
		tenantId
	);
	if (err) return out;
	for (const row of (Array.isArray(data) ? data : []) as { user_name: string; upn: string; email: string }[]) {
		if (!row.user_name) continue;
		for (const id of [row.upn, row.email]) if (id) out.set(id, row.user_name);
	}
	return out;
}

/**
 * Keeps this connector's subscriptions in step with the seats it just
 * fetched. Safe to run on every sync: it creates what is missing, updates
 * what changed, and releases seats the vendor no longer lists.
 */
export async function mirrorVendorSeats(tenantId: string, connectorId: string, seats: SeatRow[]): Promise<MirrorOutcome> {
	const outcome: MirrorOutcome = { subscriptions: 0, assigned: 0, released: 0, guessed: 0 };
	if (!isValidTenantId(tenantId) || !seats.length) return outcome;

	const byProduct = new Map<string, SeatRow[]>();
	for (const seat of seats) {
		if (!catalogFor(seat.product)) continue;
		byProduct.set(seat.product, [...(byProduct.get(seat.product) || []), seat]);
	}
	if (!byProduct.size) return outcome;

	const directory = await directoryOf(tenantId);

	for (const [product, rows] of Array.from(byProduct.entries())) {
		const catalog = catalogFor(product)!;
		const defaults = planDefaults(catalog.vendor, catalog.plan);
		const managedBy = `${connectorId}:${product}`;
		const seatCost = rows.find((r) => r.monthlyCost > 0)?.monthlyCost ?? Number(defaults?.seatCostMonthly) ?? 0;
		const currency = rows.find((r) => r.currency)?.currency || "USD";

		const data = {
			name: defaults?.name || product,
			vendor: catalog.vendor,
			plan: defaults?.plan || product,
			seatCostMonthly: seatCost,
			currency,
			seatsPurchased: rows.length,
			matchTools: defaults?.matchTools || "",
			matchPlans: defaults?.matchPlans || "",
		};
		const existing = await prisma.subscription.findFirst({ where: { databaseConfigId: tenantId, managedBy }, select: { id: true } });
		const subscription = existing
			? await prisma.subscription.update({ where: { id: existing.id }, data })
			: await prisma.subscription.create({ data: { ...data, databaseConfigId: tenantId, managedBy, notes: "" } });
		outcome.subscriptions += 1;

		const wanted = new Map<string, { displayName: string; guessed: boolean }>();
		for (const row of rows) {
			const resolved = resolveUserName(row.user, directory);
			if (!resolved) continue;
			if (resolved.guessed) outcome.guessed += 1;
			wanted.set(resolved.userName, { displayName: row.displayName || row.user, guessed: resolved.guessed });
		}

		const current = await prisma.subscriptionSeat.findMany({ where: { subscriptionId: subscription.id }, select: { id: true, userName: true, releasedAt: true } });
		const held = new Map(current.map((seat) => [seat.userName.toLowerCase(), seat]));

		for (const [userName, seat] of Array.from(wanted.entries())) {
			const have = held.get(userName.toLowerCase());
			if (have && !have.releasedAt) continue;
			await prisma.subscriptionSeat.upsert({
				where: { subscriptionId_userName: { subscriptionId: subscription.id, userName } },
				create: { subscriptionId: subscription.id, userName, displayName: seat.displayName.slice(0, 120) },
				update: { displayName: seat.displayName.slice(0, 120), releasedAt: null },
			});
			outcome.assigned += 1;
		}
		const wantedLower = new Set(Array.from(wanted.keys()).map((name) => name.toLowerCase()));
		for (const seat of current) {
			if (seat.releasedAt || wantedLower.has(seat.userName.toLowerCase())) continue;
			await prisma.subscriptionSeat.update({ where: { id: seat.id }, data: { releasedAt: new Date() } });
			outcome.released += 1;
		}
	}
	return outcome;
}

/** A one-line account of a mirror, for the connector's last-sync message. */
export function describeMirror(outcome: MirrorOutcome): string {
	if (!outcome.subscriptions) return "";
	const parts = [`${outcome.subscriptions} subscription${outcome.subscriptions === 1 ? "" : "s"} kept in step`];
	if (outcome.assigned) parts.push(`${outcome.assigned} seat${outcome.assigned === 1 ? "" : "s"} assigned`);
	if (outcome.released) parts.push(`${outcome.released} released`);
	if (outcome.guessed) parts.push(`${outcome.guessed} matched by email only`);
	return parts.join(", ");
}
