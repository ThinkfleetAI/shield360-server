import type { PortalEntitlement } from "@prisma/client";
import getMessage from "@/constants/messages";
import { FEATURE_KEY, MAX_FEATURES, MAX_SEATS } from "@/lib/licensing/issue";
import type { LicenseModuleEntry } from "@/lib/licensing/types";
import { isModuleId, orderedModules, type ModuleId } from "@/lib/modules/catalog";
import prisma from "@/lib/prisma";
import { withinTrialLimit } from "@/lib/licensing/trial";
import type { EntitlementModule, EntitlementStatus, EntitlementView } from "@/lib/portal/types";

// SHIELD: customer portal — what a customer bought, and the licence terms
// that follow from it. A customer has at most one active entitlement
// (supersededAt null); a super admin replacing it keeps the old one as history.
//
// Entitlements always name their modules. A licence with no module list grants
// every module, so a portal licence is never issued without one.

const DAY = 24 * 60 * 60 * 1000;
export const MAX_DEPLOYMENTS = 1000;

const isCount = (value: unknown, max: number): value is number =>
	typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/** An entitlement's stored modules, or null when they are not a non-empty list of known modules. */
export function parseEntitlementModules(value: unknown): EntitlementModule[] | null {
	if (!Array.isArray(value) || value.length === 0 || value.length > 16) return null;
	const entries = new Map<ModuleId, EntitlementModule>();
	for (const item of value) {
		const raw = typeof item === "string" ? { id: item } : item;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
		const { id, seats } = raw as Record<string, unknown>;
		if (!isModuleId(id)) return null;
		if (Object.keys(raw).some((key) => key !== "id" && key !== "seats")) return null;
		if (seats !== undefined && seats !== null && !isCount(seats, MAX_SEATS)) return null;
		entries.set(id, { id, ...(typeof seats === "number" ? { seats } : {}) });
	}
	return orderedModules(entries.keys()).map((id) => entries.get(id as ModuleId) as EntitlementModule);
}

export function entitlementStatus(row: Pick<PortalEntitlement, "startsAt" | "endsAt" | "supersededAt"> | null, now = Date.now()): EntitlementStatus {
	if (!row || row.supersededAt) return "none";
	if (row.endsAt.getTime() <= now) return "expired";
	if (row.startsAt.getTime() > now) return "scheduled";
	return "active";
}

export function entitlementView(row: PortalEntitlement, now = Date.now()): EntitlementView {
	return {
		id: row.id,
		modules: parseEntitlementModules(row.modules) ?? [],
		seats: row.seats,
		startsAt: row.startsAt.toISOString(),
		endsAt: row.endsAt.toISOString(),
		maxDeployments: row.maxDeployments,
		maxCollectors: row.maxCollectors ?? null,
		features: row.features,
		registryAccess: row.registryAccess,
		trial: row.trial === true,
		supersededAt: row.supersededAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
		status: row.supersededAt ? "none" : entitlementStatus(row, now),
		daysLeft: Math.max(0, Math.ceil((row.endsAt.getTime() - now) / DAY)),
	};
}

/** The customer's current entitlement row (whatever its dates), or null. */
export async function currentEntitlement(customerId: string): Promise<PortalEntitlement | null> {
	return prisma.portalEntitlement.findFirst({ where: { customerId, supersededAt: null }, orderBy: { createdAt: "desc" } });
}

export type EntitlementInput = {
	modules: EntitlementModule[];
	seats: number;
	startsAt: Date;
	endsAt: Date;
	maxDeployments: number;
	/** The machine collector limit for its licences; null for none. */
	maxCollectors: number | null;
	features: string[];
	registryAccess: boolean;
	/** SHIELD: a trial (lib/licensing/trial.ts): at most 45 days, trial licences. */
	trial: boolean;
};

function dateOf(value: unknown, endOfDay: boolean): Date | null {
	if (typeof value !== "string") return null;
	const text = value.trim();
	const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(text);
	if (!dateOnly && !/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(text)) return null;
	const ms = Date.parse(dateOnly ? `${text}T${endOfDay ? "23:59:59.000" : "00:00:00.000"}Z` : text);
	return Number.isFinite(ms) ? new Date(ms) : null;
}

/** A super admin's entitlement body, checked; or the message saying what is wrong. */
export function parseEntitlementInput(body: Record<string, unknown>, now = new Date()): [string, null] | [null, EntitlementInput] {
	const m = getMessage();
	const modules = parseEntitlementModules(body.modules);
	if (!modules) return [m.PORTAL_ADMIN_INVALID_MODULES, null];
	if (!isCount(body.seats, MAX_SEATS)) return [m.PORTAL_ADMIN_INVALID_SEATS, null];
	if (!isCount(body.maxDeployments, MAX_DEPLOYMENTS)) return [m.PORTAL_ADMIN_INVALID_MAX_DEPLOYMENTS, null];
	// Optional: blank means no collector limit.
	const noCollectorLimit = body.maxCollectors === undefined || body.maxCollectors === null || body.maxCollectors === "";
	if (!noCollectorLimit && !isCount(body.maxCollectors, MAX_SEATS)) return [m.PORTAL_ADMIN_INVALID_MAX_COLLECTORS, null];
	const maxCollectors = noCollectorLimit ? null : (body.maxCollectors as number);
	const startsAt = body.startsAt === undefined || body.startsAt === null || body.startsAt === "" ? new Date(now.getTime()) : dateOf(body.startsAt, false);
	const endsAt = dateOf(body.endsAt, true);
	if (!startsAt || !endsAt || endsAt.getTime() <= startsAt.getTime() || endsAt.getTime() <= now.getTime()) return [m.PORTAL_ADMIN_INVALID_DATES, null];
	const rawFeatures = body.features === undefined || body.features === null ? [] : body.features;
	if (!Array.isArray(rawFeatures) || rawFeatures.length > MAX_FEATURES) return [m.PORTAL_ADMIN_INVALID_FEATURES, null];
	const features: string[] = [];
	for (const feature of rawFeatures) {
		if (typeof feature !== "string" || !FEATURE_KEY.test(feature.trim())) return [m.PORTAL_ADMIN_INVALID_FEATURES, null];
		if (!features.includes(feature.trim())) features.push(feature.trim());
	}
	if (body.registryAccess !== undefined && typeof body.registryAccess !== "boolean") return [m.PORTAL_ADMIN_INVALID_REGISTRY_ACCESS, null];
	if (body.trial !== undefined && typeof body.trial !== "boolean") return [m.PORTAL_ADMIN_INVALID_TRIAL, null];
	const trial = body.trial === true;
	if (trial && !withinTrialLimit(startsAt.getTime(), endsAt.getTime())) return [m.LICENSE_ISSUER_TRIAL_TOO_LONG, null];
	for (const entry of modules) if (entry.seats !== undefined && entry.seats > (body.seats as number)) return [m.PORTAL_ADMIN_INVALID_SEATS, null];
	return [null, { modules, seats: body.seats as number, startsAt, endsAt, maxDeployments: body.maxDeployments as number, maxCollectors, features, registryAccess: body.registryAccess === true, trial }];
}

export type LicenseTerms = { seats: number; modules: LicenseModuleEntry[]; features: string[]; expiresAt: string; collectors?: number; trial?: boolean };

/**
 * The terms of a licence for this entitlement, given what the customer asked
 * for: never more seats, other modules or other features than it grants, and
 * it ends when the entitlement ends. Asking for nothing gets everything granted.
 * The entitlement's collector limit, when it has one, is always carried.
 */
export function clampToEntitlement(
	entitlement: Pick<PortalEntitlement, "modules" | "seats" | "endsAt" | "features"> & { maxCollectors?: number | null; trial?: boolean },
	requested: { seats?: number; modules?: string[]; features?: string[] } = {}
): LicenseTerms | null {
	const granted = parseEntitlementModules(entitlement.modules);
	if (!granted || !granted.length) return null;
	const wanted = requested.modules?.length ? new Set(requested.modules) : null;
	const modules = granted
		.filter((entry) => !wanted || wanted.has(entry.id))
		.map((entry): LicenseModuleEntry => ({ id: entry.id, ...(entry.seats ? { seats: entry.seats } : {}) }));
	if (!modules.length) return null;
	const seats = Math.max(1, Math.min(entitlement.seats, requested.seats && requested.seats > 0 ? Math.floor(requested.seats) : entitlement.seats));
	for (const entry of modules) if (entry.seats && entry.seats > seats) entry.seats = seats;
	const features = requested.features ? entitlement.features.filter((feature) => requested.features?.includes(feature)) : [...entitlement.features];
	const collectors = typeof entitlement.maxCollectors === "number" && entitlement.maxCollectors >= 1 ? entitlement.maxCollectors : undefined;
	return {
		seats,
		modules,
		features,
		expiresAt: entitlement.endsAt.toISOString(),
		...(collectors !== undefined ? { collectors } : {}),
		...(entitlement.trial ? { trial: true } : {}),
	};
}
