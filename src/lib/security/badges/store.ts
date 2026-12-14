import { randomBytes } from "crypto";
import prisma from "@/lib/prisma";
import { STALE_AFTER_MS, isBadgeCheck, parseBadgeSettings, type BadgeSettings, type CheckResult, type SettingsError } from "./model";
import { publicBaseUrl } from "./base-url";

// SHIELD: "Secured by Shield360" badge — the settings behind the Security tab.
//
// One badge per app per environment, always read and changed within the
// caller's current database config (the scope the route resolves from the
// session, never an id from the request). A badge in another environment or
// organisation is "not found", not "forbidden".

export type BadgeScope = { databaseConfigId: string; userId: string };

/** A fresh public id: 18 random bytes, 24 base64url characters. */
export const newPublicId = () => randomBytes(18).toString("base64url");

const SELECT = {
	id: true,
	publicId: true,
	app: true,
	displayName: true,
	enabled: true,
	checks: true,
	allowedDomains: true,
	showOrganisation: true,
	status: true,
	results: true,
	evaluatedAt: true,
	lastVerifiedAt: true,
	failingSince: true,
	updatedAt: true,
} as const;

type Row = {
	id: string;
	publicId: string;
	app: string;
	displayName: string | null;
	enabled: boolean;
	checks: string[];
	allowedDomains: string[];
	showOrganisation: boolean;
	status: string;
	results: unknown;
	evaluatedAt: Date | null;
	lastVerifiedAt: Date | null;
	failingSince: Date | null;
	updatedAt: Date;
};

export type BadgeSettingsView = {
	id: string;
	publicId: string;
	app: string;
	displayName: string | null;
	enabled: boolean;
	checks: string[];
	allowedDomains: string[];
	showOrganisation: boolean;
	status: string;
	/** Whether the public endpoints show it as verified now (fresh, enabled, verified). */
	verifiesNow: boolean;
	results: CheckResult[];
	evaluatedAt: string | null;
	lastVerifiedAt: string | null;
	failingSince: string | null;
	baseUrl: string;
};

export function viewOf(row: Row, now: Date = new Date()): BadgeSettingsView {
	const fresh = !!row.evaluatedAt && now.getTime() - row.evaluatedAt.getTime() <= STALE_AFTER_MS;
	return {
		id: row.id,
		publicId: row.publicId,
		app: row.app,
		displayName: row.displayName,
		enabled: row.enabled,
		checks: row.checks.filter(isBadgeCheck),
		allowedDomains: row.allowedDomains,
		showOrganisation: row.showOrganisation,
		status: row.status,
		// The module is checked on the public side; here it is the badge's own state.
		verifiesNow: row.enabled && row.status === "verified" && fresh,
		results: (Array.isArray(row.results) ? row.results : []) as CheckResult[],
		evaluatedAt: row.evaluatedAt?.toISOString() ?? null,
		lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
		failingSince: row.failingSince?.toISOString() ?? null,
		baseUrl: publicBaseUrl(),
	};
}

export async function badgeForApp(scope: BadgeScope, app: string): Promise<BadgeSettingsView | null> {
	const row = await prisma.appBadge.findUnique({ where: { databaseConfigId_app: { databaseConfigId: scope.databaseConfigId, app } }, select: SELECT });
	return row ? viewOf(row as Row) : null;
}

export async function badgeById(scope: BadgeScope, id: string): Promise<BadgeSettingsView | null> {
	const row = await prisma.appBadge.findFirst({ where: { id, databaseConfigId: scope.databaseConfigId }, select: SELECT });
	return row ? viewOf(row as Row) : null;
}

const settingsOf = (view: BadgeSettingsView): BadgeSettings => ({
	enabled: view.enabled,
	checks: view.checks.filter(isBadgeCheck),
	allowedDomains: view.allowedDomains,
	showOrganisation: view.showOrganisation,
	displayName: view.displayName,
});

export type SaveOutcome = { error: SettingsError } | { badge: BadgeSettingsView; created: boolean };

/** Creates the app's badge (with the given settings, else the defaults: off, every check). Returns the existing one unchanged if there is one. */
export async function createBadge(scope: BadgeScope, app: string, body: unknown): Promise<SaveOutcome> {
	const existing = await badgeForApp(scope, app);
	if (existing) return { badge: existing, created: false };
	const [error, settings] = parseBadgeSettings(body ?? {});
	if (error || !settings) return { error: error || "shape" };
	try {
		const row = await prisma.appBadge.create({
			data: { publicId: newPublicId(), databaseConfigId: scope.databaseConfigId, app, createdByUserId: scope.userId, ...settings },
			select: SELECT,
		});
		return { badge: viewOf(row as Row), created: true };
	} catch {
		// Two requests raced to create it: the other one won.
		const raced = await badgeForApp(scope, app);
		if (raced) return { badge: raced, created: false };
		throw new Error("The badge could not be saved.");
	}
}

/** Changes a badge's settings. A change to what it states (checks, enablement) asks for a fresh evaluation, so the badge is pending until then. */
export async function updateBadge(scope: BadgeScope, id: string, body: unknown): Promise<SaveOutcome | null> {
	const current = await badgeById(scope, id);
	if (!current) return null;
	const [error, settings] = parseBadgeSettings(body, settingsOf(current));
	if (error || !settings) return { error: error || "shape" };
	const statesChanged = settings.enabled !== current.enabled || settings.checks.join(",") !== current.checks.join(",");
	const { count } = await prisma.appBadge.updateMany({
		where: { id, databaseConfigId: scope.databaseConfigId },
		data: { ...settings, ...(statesChanged ? { status: "pending", evaluatedAt: null } : {}) },
	});
	if (!count) return null;
	const badge = await badgeById(scope, id);
	return badge ? { badge, created: false } : null;
}

/** A new public id: every embed of the old one stops verifying. */
export async function rotatePublicId(scope: BadgeScope, id: string): Promise<BadgeSettingsView | null> {
	const { count } = await prisma.appBadge.updateMany({ where: { id, databaseConfigId: scope.databaseConfigId }, data: { publicId: newPublicId() } });
	return count ? badgeById(scope, id) : null;
}

export async function deleteBadge(scope: BadgeScope, id: string): Promise<boolean> {
	const { count } = await prisma.appBadge.deleteMany({ where: { id, databaseConfigId: scope.databaseConfigId } });
	return count > 0;
}
