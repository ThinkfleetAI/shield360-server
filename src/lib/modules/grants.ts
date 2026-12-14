import getMessage from "@/constants/messages";
import { isModuleId, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: product modules — the platform administrator's manual grants
// (organisation_module_grants, source "manual") for sales-led deals, and the
// grandfathered grants every organisation was given at launch. Hosted SaaS
// only; a self-hosted deployment's modules come from its licences.
//
// Input, for PUT /api/admin/organisations/[id]/modules:
//
//   {
//     "manual": [{ "module": "finance", "seats": 50, "startsAt": "2026-11-01", "endsAt": "2027-10-31", "note": "Order 1042" }],
//     "endGrandfathered": "2027-01-31"   // optional: when the launch grants end; null to keep them open-ended
//   }
//
// `manual` replaces every manual grant the organisation has; an empty list
// removes them all. Grandfathered grants are never deleted, only ended.

export type ManualGrantInput = {
	module: ModuleId;
	seats: number | null;
	startsAt: Date | null;
	endsAt: Date | null;
	note: string | null;
};

export type GrantChange = {
	manual: ManualGrantInput[];
	/** undefined: leave the grandfathered grants alone; null: no end; a date: they end then. */
	endGrandfathered?: Date | null;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NOTE = 500;

function dateOf(value: unknown): Date | null | undefined {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value !== "string") return undefined;
	const text = DAY.test(value.trim()) ? `${value.trim()}T00:00:00.000Z` : value.trim();
	const date = new Date(text);
	return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Checks a grant change. Returns the error message to answer 400 with, or the change. */
export function parseGrantChange(body: unknown): [string | null, GrantChange | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MODULE_GRANTS_INVALID, null];
	const raw = body as Record<string, unknown>;
	if (!Array.isArray(raw.manual) || raw.manual.length > 16) return [m.MODULE_GRANTS_INVALID, null];

	const manual: ManualGrantInput[] = [];
	const seen = new Set<string>();
	for (const item of raw.manual) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return [m.MODULE_GRANTS_INVALID, null];
		const entry = item as Record<string, unknown>;
		if (!isModuleId(entry.module) || seen.has(entry.module)) return [m.MODULE_GRANTS_INVALID_MODULE, null];
		seen.add(entry.module);
		const seats = entry.seats === undefined || entry.seats === null ? null : entry.seats;
		if (seats !== null && (typeof seats !== "number" || !Number.isInteger(seats) || seats < 1 || seats > 10_000_000)) {
			return [m.MODULE_GRANTS_INVALID, null];
		}
		const startsAt = dateOf(entry.startsAt);
		const endsAt = dateOf(entry.endsAt);
		if (startsAt === undefined || endsAt === undefined) return [m.MODULE_GRANTS_INVALID_DATE, null];
		if (startsAt && endsAt && endsAt <= startsAt) return [m.MODULE_GRANTS_INVALID_DATE, null];
		if (entry.note !== undefined && entry.note !== null && (typeof entry.note !== "string" || entry.note.length > MAX_NOTE)) {
			return [m.MODULE_GRANTS_INVALID, null];
		}
		manual.push({
			module: entry.module,
			seats: seats as number | null,
			startsAt,
			endsAt,
			note: typeof entry.note === "string" && entry.note.trim() ? entry.note.trim() : null,
		});
	}

	let endGrandfathered: Date | null | undefined;
	if ("endGrandfathered" in raw) {
		endGrandfathered = dateOf(raw.endGrandfathered);
		if (endGrandfathered === undefined) return [m.MODULE_GRANTS_INVALID_DATE, null];
	}
	return [null, { manual, ...(endGrandfathered !== undefined ? { endGrandfathered } : {}) }];
}

/** Writes a change in one transaction and forgets the organisation's cached modules. */
export async function applyGrantChange(organisationId: string, change: GrantChange, userId: string | null): Promise<void> {
	const { default: prisma } = await import("@/lib/prisma");
	await prisma.$transaction(async (tx) => {
		await tx.organisationModuleGrant.deleteMany({ where: { organisationId, source: "manual" } });
		if (change.manual.length) {
			await tx.organisationModuleGrant.createMany({
				data: change.manual.map((grant) => ({
					organisationId,
					module: grant.module,
					source: "manual",
					seats: grant.seats,
					startsAt: grant.startsAt,
					endsAt: grant.endsAt,
					note: grant.note,
					createdByUserId: userId,
				})),
			});
		}
		if (change.endGrandfathered !== undefined) {
			await tx.organisationModuleGrant.updateMany({
				where: { organisationId, source: "grandfathered" },
				data: { endsAt: change.endGrandfathered },
			});
		}
	});
	const { invalidateEntitlements } = await import("@/lib/modules/entitlements");
	invalidateEntitlements(organisationId);
}

/** Every grant row an organisation has, ended ones included, for the administrator. */
export async function listGrantRows(organisationId: string) {
	const { default: prisma } = await import("@/lib/prisma");
	return prisma.organisationModuleGrant.findMany({
		where: { organisationId },
		orderBy: [{ source: "asc" }, { module: "asc" }],
		select: { module: true, source: true, seats: true, startsAt: true, endsAt: true, note: true, createdAt: true, updatedAt: true },
	});
}
