import type { IssuedLicense, Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import type { IssuedLicenseDetail, IssuedLicenseStatus, IssuedLicenseView } from "@/lib/licensing/issued-types";
import type { IssueInput, IssuedPayload } from "@/lib/licensing/issue";
import type { LicenseModuleEntry } from "@/lib/licensing/types";
import { DEFAULT_GRACE_DAYS, parseLicenseModules } from "@/lib/licensing/verify";
import { decryptValue, encryptValue } from "@/utils/crypto";
// SHIELD: usage metering — company-wide terms.
import { parseCompanyWide } from "@/lib/usage/shared";

// SHIELD: licensing — the hosted SaaS's record of the licences it signed.
// The licence string is a credential: it is written as enc:v1 ciphertext and
// only getIssuedLicense decrypts it, for a platform administrator.

export const MAX_REVOKE_REASON = 500;
/** A record id (cuid) or a licence id (lic_…). */
export const ISSUED_LICENSE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function statusOf(row: Pick<IssuedLicense, "revokedAt" | "notBefore" | "expiresAt">, now = Date.now()): IssuedLicenseStatus {
	if (row.revokedAt) return "revoked";
	if (row.expiresAt.getTime() <= now) return "expired";
	if (row.notBefore.getTime() > now) return "scheduled";
	return "active";
}

function viewOf(row: IssuedLicense, issuers: Map<string, string>): IssuedLicenseView {
	return {
		id: row.id,
		licenseId: row.licenseId,
		kind: row.kind === "addon" ? "addon" : "base",
		customerName: row.customerName,
		customerId: row.customerId,
		seats: row.seats,
		collectors: row.collectors ?? null,
		// SHIELD: usage metering.
		users: row.users ?? null,
		apps: row.apps ?? null,
		companyWide: row.companyWide === null ? null : parseCompanyWide(row.companyWide),
		// SHIELD: a trial licence.
		trial: row.trial === true,
		modules: row.modules === null ? null : parseLicenseModules(row.modules) ?? null,
		features: row.features,
		notBefore: row.notBefore.toISOString(),
		expiresAt: row.expiresAt.toISOString(),
		graceDays: row.graceDays,
		deploymentId: row.deploymentId,
		kid: row.kid,
		note: row.note,
		issuedByUserId: row.issuedByUserId,
		issuedBy: issuers.get(row.issuedByUserId) ?? null,
		createdAt: row.createdAt.toISOString(),
		revokedAt: row.revokedAt?.toISOString() ?? null,
		revokeReason: row.revokeReason,
		status: statusOf(row),
		// SHIELD: customer portal — the portal customer and install it was issued for.
		portalCustomerId: row.portalCustomerId ?? null,
		portalDeploymentId: row.portalDeploymentId ?? null,
	};
}

async function issuersOf(rows: IssuedLicense[]): Promise<Map<string, string>> {
	const ids = Array.from(new Set(rows.map((row) => row.issuedByUserId)));
	if (!ids.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true, name: true } });
	const found = new Map(users.map((user) => [user.id, user.email || user.name || user.id]));
	// SHIELD: customer portal — a self-service licence's issuer is a portal person.
	const rest = ids.filter((id) => !found.has(id));
	if (rest.length && prisma.portalUser) {
		const people = await prisma.portalUser.findMany({ where: { id: { in: rest } }, select: { id: true, email: true } }).catch(() => []);
		for (const person of people) found.set(person.id, person.email);
	}
	return found;
}

/** The payload's modules as the record keeps them: every entry an object. */
const modulesOf = (payload: IssuedPayload): LicenseModuleEntry[] | null =>
	payload.modules ? payload.modules.map((entry) => (typeof entry === "string" ? { id: entry } : entry)) : null;

export async function recordIssuedLicense(
	input: IssueInput,
	payload: IssuedPayload,
	token: string,
	issuedByUserId: string,
	// SHIELD: customer portal — which portal customer and install it is for.
	portal: { customerId?: string; deploymentId?: string } = {}
): Promise<IssuedLicenseView> {
	const modules = modulesOf(payload);
	const row = await prisma.issuedLicense.create({
		data: {
			licenseId: payload.licenseId,
			kind: input.kind,
			customerName: payload.customer.name,
			customerId: payload.customer.id ?? null,
			seats: payload.seats ?? 0,
			collectors: payload.collectors ?? null,
			users: payload.users ?? null,
			apps: payload.apps ?? null,
			companyWide: payload.companyWide ? (payload.companyWide as unknown as Prisma.InputJsonValue) : undefined,
			trial: payload.trial === true,
			modules: modules === null ? undefined : (modules as unknown as Prisma.InputJsonValue),
			features: payload.features,
			notBefore: new Date(payload.notBefore),
			expiresAt: new Date(payload.expiresAt),
			graceDays: payload.graceDays ?? DEFAULT_GRACE_DAYS,
			deploymentId: payload.deploymentId ?? null,
			kid: payload.kid,
			token: encryptValue(token),
			note: input.note ?? null,
			issuedByUserId,
			...(portal.customerId ? { portalCustomerId: portal.customerId } : {}),
			...(portal.deploymentId ? { portalDeploymentId: portal.deploymentId } : {}),
		},
	});
	return viewOf(row, await issuersOf([row]));
}

/** Every issued licence, newest first, without licence strings. */
export async function listIssuedLicenses(): Promise<IssuedLicenseView[]> {
	const rows = await prisma.issuedLicense.findMany({ orderBy: { createdAt: "desc" }, take: 1000 });
	const issuers = await issuersOf(rows);
	return rows.map((row) => viewOf(row, issuers));
}

/** One licence with its decrypted licence string, or null. */
export async function getIssuedLicense(id: string): Promise<IssuedLicenseDetail | null> {
	const row = await prisma.issuedLicense.findFirst({ where: { OR: [{ id }, { licenseId: id }] } });
	if (!row) return null;
	return { ...viewOf(row, await issuersOf([row])), token: decryptValue(row.token, { logErrors: false }) };
}

export type RevokeOutcome = { ok: true; license: IssuedLicenseView } | { ok: false; reason: "not_found" | "already_revoked" };

export async function revokeIssuedLicense(id: string, reason: string, userId: string): Promise<RevokeOutcome> {
	const row = await prisma.issuedLicense.findFirst({ where: { OR: [{ id }, { licenseId: id }] } });
	if (!row) return { ok: false, reason: "not_found" };
	if (row.revokedAt) return { ok: false, reason: "already_revoked" };
	// Only an unrevoked row is changed, so two revocations never both win.
	const updated = await prisma.issuedLicense.updateMany({
		where: { id: row.id, revokedAt: null },
		data: { revokedAt: new Date(), revokedByUserId: userId, revokeReason: reason },
	});
	if (updated.count === 0) return { ok: false, reason: "already_revoked" };
	const fresh = await prisma.issuedLicense.findUniqueOrThrow({ where: { id: row.id } });
	return { ok: true, license: viewOf(fresh, await issuersOf([fresh])) };
}

/** The licence ids revoked here, for REVOKED_LICENSE_IDS in the next release. */
export async function listRevokedLicenseIds(): Promise<{ licenseId: string; customerName: string; revokedAt: string }[]> {
	const rows = await prisma.issuedLicense.findMany({
		where: { revokedAt: { not: null } },
		orderBy: { revokedAt: "asc" },
		select: { licenseId: true, customerName: true, revokedAt: true },
	});
	return rows.map((row) => ({ licenseId: row.licenseId, customerName: row.customerName, revokedAt: (row.revokedAt as Date).toISOString() }));
}
