import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import prisma from "@/lib/prisma";
import { isValidTenantId } from "@/lib/platform/collector/tenant";

// Subscriptions an organisation holds, and who has a seat.
//
// Every function takes the tenant and scopes by it, including the ones that
// act on an id. An id alone is never enough: ids are guessable and a seat is
// somebody's name.

export type SubscriptionInput = {
	name: string;
	vendor: string;
	plan?: string;
	seatCostMonthly?: number;
	currency?: string;
	seatsPurchased?: number;
	matchTools?: string;
	matchPlans?: string;
	notes?: string;
};

const MAX_NAME = 200;
const MAX_LISTED_CHARGES = 50;
/** No single top-up is this large; a bigger number is a typo. */
const MAX_CHARGE = 1_000_000;
export const CHARGE_KINDS = ["extra_usage", "other"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
const MAX_NOTES = 2000;

function clean(value: unknown, max = MAX_NAME): string {
	return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function positive(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Validates an input, returning the first problem a person should fix. */
export function validateSubscription(input: SubscriptionInput): string | null {
	if (!clean(input.name)) return "A subscription needs a name.";
	if (!clean(input.vendor)) return "A subscription needs a vendor.";
	if (positive(input.seatCostMonthly) === 0 && input.seatCostMonthly !== 0) {
		return "The seat cost must be a number.";
	}
	return null;
}

export async function listSubscriptions(tenantId: string) {
	if (!isValidTenantId(tenantId)) return [];
	const rows = await prisma.subscription.findMany({
		where: { databaseConfigId: tenantId },
		include: {
			seats: { where: { releasedAt: null }, orderBy: { userName: "asc" } },
			charges: { orderBy: { chargedAt: "desc" }, take: MAX_LISTED_CHARGES },
		},
		orderBy: { name: "asc" },
	});
	return rows.map((row) => ({
		id: row.id,
		name: row.name,
		vendor: row.vendor,
		plan: row.plan,
		seatCostMonthly: row.seatCostMonthly,
		currency: row.currency,
		seatsPurchased: row.seatsPurchased,
		matchTools: row.matchTools,
		matchPlans: row.matchPlans,
		notes: row.notes,
		/** The spend connector keeping this one in step with the vendor, or null when entered by hand. */
		managedBy: row.managedBy ?? null,
		seats: row.seats.map((seat) => ({
			id: seat.id,
			userName: seat.userName,
			displayName: seat.displayName,
			assignedAt: seat.assignedAt,
		})),
		charges: row.charges.map((charge) => ({
			id: charge.id,
			amount: charge.amount,
			chargedAt: charge.chargedAt,
			kind: charge.kind,
			note: charge.note,
			userName: charge.userName ?? "",
		})),
		monthlyCost:
			Math.max(row.seatsPurchased, row.seats.length) * row.seatCostMonthly,
	}));
}

export async function createSubscription(
	tenantId: string,
	input: SubscriptionInput,
	createdByUserId?: string
) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	return prisma.subscription.create({
		data: {
			databaseConfigId: tenantId,
			name: clean(input.name),
			vendor: normalizeVendor(clean(input.vendor, 60)),
			plan: clean(input.plan, 60),
			seatCostMonthly: positive(input.seatCostMonthly),
			currency: clean(input.currency, 8) || "USD",
			seatsPurchased: Math.floor(positive(input.seatsPurchased)),
			matchTools: clean(input.matchTools, 500),
			matchPlans: clean(input.matchPlans, 500),
			notes: clean(input.notes, MAX_NOTES),
			createdByUserId,
		},
	});
}

export async function updateSubscription(
	tenantId: string,
	id: string,
	input: SubscriptionInput
) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	// Scoped by tenant as well as id, so an id from another account updates
	// nothing rather than something.
	const { count } = await prisma.subscription.updateMany({
		where: { id, databaseConfigId: tenantId },
		data: {
			name: clean(input.name),
			vendor: normalizeVendor(clean(input.vendor, 60)),
			plan: clean(input.plan, 60),
			seatCostMonthly: positive(input.seatCostMonthly),
			currency: clean(input.currency, 8) || "USD",
			seatsPurchased: Math.floor(positive(input.seatsPurchased)),
			matchTools: clean(input.matchTools, 500),
			matchPlans: clean(input.matchPlans, 500),
			notes: clean(input.notes, MAX_NOTES),
		},
	});
	return count > 0;
}

export async function deleteSubscription(tenantId: string, id: string) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const { count } = await prisma.subscription.deleteMany({
		where: { id, databaseConfigId: tenantId },
	});
	return count > 0;
}

/**
 * Gives a person a seat.
 *
 * Re-assigning someone who was released takes the old row back rather than
 * leaving two, so seat history stays one row per person per subscription.
 */
export async function assignSeat(
	tenantId: string,
	subscriptionId: string,
	userName: string,
	displayName: string,
	assignedByUserId?: string
) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const name = clean(userName, 120);
	if (!name) throw new Error("A seat needs the user name the collector reports.");

	const owned = await prisma.subscription.findFirst({
		where: { id: subscriptionId, databaseConfigId: tenantId },
		select: { id: true },
	});
	if (!owned) return null;

	return prisma.subscriptionSeat.upsert({
		where: { subscriptionId_userName: { subscriptionId, userName: name } },
		create: {
			subscriptionId,
			userName: name,
			displayName: clean(displayName, 120),
			assignedByUserId,
		},
		update: {
			displayName: clean(displayName, 120),
			releasedAt: null,
			assignedByUserId,
		},
	});
}

export async function releaseSeat(tenantId: string, seatId: string) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const { count } = await prisma.subscriptionSeat.updateMany({
		where: { id: seatId, subscription: { databaseConfigId: tenantId } },
		data: { releasedAt: new Date() },
	});
	return count > 0;
}

export type ChargeInput = {
	amount?: unknown;
	chargedAt?: unknown;
	kind?: unknown;
	note?: unknown;
	/** SHIELD: the seat holder it was for; optional. */
	userName?: unknown;
};

/** A collector user name: what seats are held by. */
const USER_NAME = /^[A-Za-z0-9._@\\ -]{1,120}$/;

/** A valid charge, or the first problem a person should fix. */
export function parseCharge(
	input: ChargeInput
): { amount: number; chargedAt: Date; kind: ChargeKind; note: string; userName?: string } | { error: string } {
	const amount = Number(input?.amount);
	if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_CHARGE) {
		return { error: "A charge needs an amount above zero." };
	}
	const chargedAt = typeof input?.chargedAt === "string" ? new Date(input.chargedAt) : new Date(NaN);
	if (Number.isNaN(chargedAt.getTime())) return { error: "A charge needs the date it was charged." };
	if (chargedAt.getTime() > Date.now() + 24 * 60 * 60 * 1000) {
		return { error: "A charge cannot be dated in the future." };
	}
	const kind = CHARGE_KINDS.includes(input?.kind as ChargeKind) ? (input.kind as ChargeKind) : "extra_usage";
	const parsed = { amount: Math.round(amount * 100) / 100, chargedAt, kind, note: clean(input?.note, MAX_NOTES) };
	if (input?.userName === undefined || input.userName === null || input.userName === "") return parsed;
	const userName = typeof input.userName === "string" ? input.userName.trim() : "";
	if (!USER_NAME.test(userName)) return { error: "The person must be a user name as the collector reports it." };
	return { ...parsed, userName };
}

/**
 * Records a one-off charge, such as extra usage bought when a plan's limit ran
 * out. Returns null when the subscription is not this tenant's.
 */
export async function addCharge(
	tenantId: string,
	subscriptionId: string,
	charge: { amount: number; chargedAt: Date; kind: ChargeKind; note: string; userName?: string },
	createdByUserId?: string
) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const owned = await prisma.subscription.findFirst({
		where: { id: subscriptionId, databaseConfigId: tenantId },
		select: { id: true },
	});
	if (!owned) return null;
	return prisma.subscriptionCharge.create({
		data: { subscriptionId, ...charge, createdByUserId },
	});
}

export async function deleteCharge(tenantId: string, chargeId: string) {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const { count } = await prisma.subscriptionCharge.deleteMany({
		where: { id: chargeId, subscription: { databaseConfigId: tenantId } },
	});
	return count > 0;
}
