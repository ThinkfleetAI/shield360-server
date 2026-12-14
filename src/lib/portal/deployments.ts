import type { IssuedLicense, PortalDeployment } from "@prisma/client";
import getMessage from "@/constants/messages";
import { IDENTIFIER, issueLicense, SigningKeyError, type IssueInput } from "@/lib/licensing/issue";
import { TRIAL_GRACE_DAYS } from "@/lib/licensing/trial";
import { recordIssuedLicense, statusOf } from "@/lib/licensing/issued";
import { parseLicenseModules } from "@/lib/licensing/verify";
import prisma from "@/lib/prisma";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { clampToEntitlement, currentEntitlement, entitlementStatus } from "@/lib/portal/entitlement";
import type { DeploymentEnvironment, PortalDeploymentView, PortalLicenseView } from "@/lib/portal/types";
import { DEPLOYMENT_ENVIRONMENTS } from "@/lib/portal/types";

// SHIELD: customer portal — registered installs and the licences issued for
// them. Every function takes the customer id from the portal session (or a
// super admin's route) and scopes every query by it: a deployment or licence
// of another customer is "not found".

export const GENERATED_DEPLOYMENT_ID = /^s360d_[A-Za-z0-9]{20}$/;
export const MAX_DEPLOYMENT_NAME = 120;
/** Self-service licences a customer may generate per hour. */
const GENERATE_PER_HOUR = 20;

/**
 * A deployment id as an install generates it (s360d_…), or a custom one the
 * issuer accepts (SHIELD360_DEPLOYMENT_ID). Anything starting s360d_ must be
 * a whole generated id: a truncated paste would bind a licence to no install.
 */
export const isDeploymentId = (value: unknown): value is string =>
	typeof value === "string" && (value.startsWith("s360d_") ? GENERATED_DEPLOYMENT_ID.test(value) : IDENTIFIER.test(value));

export function licenseView(row: IssuedLicense): PortalLicenseView {
	const modules = row.modules === null ? null : parseLicenseModules(row.modules);
	return {
		id: row.id,
		licenseId: row.licenseId,
		seats: row.seats,
		modules: modules ? modules.map((entry) => ({ id: entry.id, ...(entry.seats ? { seats: entry.seats } : {}) })) : null,
		features: row.features,
		notBefore: row.notBefore.toISOString(),
		expiresAt: row.expiresAt.toISOString(),
		createdAt: row.createdAt.toISOString(),
		revokedAt: row.revokedAt?.toISOString() ?? null,
		deploymentId: row.deploymentId,
		status: statusOf(row),
		trial: row.trial === true,
	};
}

type DeploymentWithLicenses = PortalDeployment & { issuedLicenses?: IssuedLicense[] };

export function deploymentView(row: DeploymentWithLicenses): PortalDeploymentView {
	const licenses = [...(row.issuedLicenses || [])].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
	return {
		id: row.id,
		deploymentId: row.deploymentId,
		name: row.name,
		environment: (DEPLOYMENT_ENVIRONMENTS as readonly string[]).includes(row.environment) ? (row.environment as DeploymentEnvironment) : "other",
		createdAt: row.createdAt.toISOString(),
		archivedAt: row.archivedAt?.toISOString() ?? null,
		licenseCount: licenses.length,
		latestLicense: licenses[0] ? licenseView(licenses[0]) : null,
	};
}

export async function listDeployments(customerId: string, { includeArchived = true } = {}): Promise<PortalDeploymentView[]> {
	const rows = await prisma.portalDeployment.findMany({
		where: { customerId, ...(includeArchived ? {} : { archivedAt: null }) },
		include: { issuedLicenses: { where: { portalCustomerId: customerId }, orderBy: { createdAt: "desc" }, take: 50 } },
		orderBy: { createdAt: "desc" },
		take: 500,
	});
	return rows.map(deploymentView);
}

export const activeDeploymentCount = (customerId: string) => prisma.portalDeployment.count({ where: { customerId, archivedAt: null } });

export type RegisterInput = { deploymentId: string; name: string; environment: DeploymentEnvironment };

export function parseRegisterInput(body: Record<string, unknown>): [string, null] | [null, RegisterInput] {
	const m = getMessage();
	const deploymentId = typeof body.deploymentId === "string" ? body.deploymentId.trim() : "";
	if (!isDeploymentId(deploymentId)) return [m.PORTAL_DEPLOYMENT_INVALID_ID, null];
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > MAX_DEPLOYMENT_NAME) return [m.PORTAL_DEPLOYMENT_INVALID_NAME, null];
	const environment = body.environment === undefined ? "production" : body.environment;
	if (typeof environment !== "string" || !(DEPLOYMENT_ENVIRONMENTS as readonly string[]).includes(environment)) return [m.PORTAL_DEPLOYMENT_INVALID_ENVIRONMENT, null];
	return [null, { deploymentId, name, environment: environment as DeploymentEnvironment }];
}

export type RegisterOutcome =
	| { ok: true; deployment: PortalDeploymentView }
	| { ok: false; reason: "no_entitlement" | "limit_reached" | "duplicate" };

export async function registerDeployment(customerId: string, input: RegisterInput, registeredByUserId: string): Promise<RegisterOutcome> {
	const entitlement = await currentEntitlement(customerId);
	if (entitlementStatus(entitlement) !== "active" || !entitlement) return { ok: false, reason: "no_entitlement" };
	const existing = await prisma.portalDeployment.findFirst({ where: { customerId, deploymentId: input.deploymentId } });
	if (existing && !existing.archivedAt) return { ok: false, reason: "duplicate" };
	if ((await activeDeploymentCount(customerId)) >= entitlement.maxDeployments) return { ok: false, reason: "limit_reached" };
	const row = existing
		? await prisma.portalDeployment.update({ where: { id: existing.id }, data: { archivedAt: null, name: input.name, environment: input.environment } })
		: await prisma.portalDeployment.create({ data: { customerId, deploymentId: input.deploymentId, name: input.name, environment: input.environment, registeredByUserId } });
	return { ok: true, deployment: deploymentView(row) };
}

/** Archives one of the customer's deployments. Null when it is not theirs. */
export async function archiveDeployment(customerId: string, id: string): Promise<PortalDeploymentView | null> {
	const row = await prisma.portalDeployment.findFirst({ where: { id, customerId } });
	if (!row) return null;
	if (row.archivedAt) return deploymentView(row);
	const updated = await prisma.portalDeployment.update({ where: { id: row.id }, data: { archivedAt: new Date() } });
	return deploymentView(updated);
}

/** The customer's deployment, or null. */
export const findDeployment = (customerId: string, id: string) => prisma.portalDeployment.findFirst({ where: { id, customerId } });

export async function listDeploymentLicenses(customerId: string, deploymentRowId: string): Promise<PortalLicenseView[] | null> {
	const deployment = await findDeployment(customerId, deploymentRowId);
	if (!deployment) return null;
	const rows = await prisma.issuedLicense.findMany({
		where: { portalCustomerId: customerId, portalDeploymentId: deployment.id },
		orderBy: { createdAt: "desc" },
		take: 100,
	});
	return rows.map(licenseView);
}

export type GenerateRequest = { seats?: number; modules?: string[]; features?: string[] };

export function parseGenerateRequest(body: Record<string, unknown>): [string, null] | [null, GenerateRequest] {
	const m = getMessage();
	const request: GenerateRequest = {};
	if (body.seats !== undefined && body.seats !== null) {
		if (typeof body.seats !== "number" || !Number.isInteger(body.seats) || body.seats < 1) return [m.PORTAL_LICENSE_INVALID_REQUEST, null];
		request.seats = body.seats;
	}
	for (const key of ["modules", "features"] as const) {
		const value = body[key];
		if (value === undefined || value === null) continue;
		if (!Array.isArray(value) || value.length > 64 || value.some((item) => typeof item !== "string" || item.length > 64)) return [m.PORTAL_LICENSE_INVALID_REQUEST, null];
		request[key] = value as string[];
	}
	return [null, request];
}

export type GenerateOutcome =
	| { ok: true; license: PortalLicenseView; token: string }
	| { ok: false; reason: "not_found" | "archived" | "no_entitlement" | "limit_reached" | "nothing_granted" | "rate_limited" | "signing_unavailable" | "failed" };

/**
 * Issues a base licence bound to one of the customer's registered installs,
 * on the terms of the active entitlement (clampToEntitlement), through the
 * same signer and ledger as the super admin issuer.
 */
export async function generateDeploymentLicense(
	customer: { id: string; name: string; slug: string },
	deploymentRowId: string,
	requested: GenerateRequest,
	portalUserId: string,
	now = new Date()
): Promise<GenerateOutcome> {
	const deployment = await findDeployment(customer.id, deploymentRowId);
	if (!deployment) return { ok: false, reason: "not_found" };
	if (deployment.archivedAt) return { ok: false, reason: "archived" };
	const entitlement = await currentEntitlement(customer.id);
	if (!entitlement || entitlementStatus(entitlement, now.getTime()) !== "active") return { ok: false, reason: "no_entitlement" };
	// An entitlement cut below the installs already registered issues for none until some are archived.
	if ((await activeDeploymentCount(customer.id)) > entitlement.maxDeployments) return { ok: false, reason: "limit_reached" };
	const terms = clampToEntitlement(entitlement, requested);
	if (!terms) return { ok: false, reason: "nothing_granted" };
	const limited = await getLimiter().consume(`portal:license:${customer.id}`, GENERATE_PER_HOUR, 60 * 60 * 1000);
	if (!limited.allowed) return { ok: false, reason: "rate_limited" };

	const input: IssueInput = {
		kind: "base",
		customerName: customer.name,
		customerId: customer.slug,
		seats: terms.seats,
		modules: terms.modules,
		features: terms.features,
		expiresAt: terms.expiresAt,
		// SHIELD: a trial entitlement issues trial licences, with a trial's grace.
		graceDays: terms.trial ? TRIAL_GRACE_DAYS : 30,
		...(terms.trial ? { trial: true } : {}),
		deploymentId: deployment.deploymentId,
		// The entitlement's machine collector limit; absent when it has none.
		collectors: terms.collectors,
		note: getMessage().PORTAL_LICENSE_NOTE,
	};
	let issued: ReturnType<typeof issueLicense>;
	try {
		issued = issueLicense(input, { now });
	} catch (error) {
		return { ok: false, reason: error instanceof SigningKeyError ? "signing_unavailable" : "failed" };
	}
	try {
		await recordIssuedLicense(input, issued.payload, issued.token, portalUserId, { customerId: customer.id, deploymentId: deployment.id });
	} catch {
		// Not recorded, so not handed out.
		return { ok: false, reason: "failed" };
	}
	const row = await prisma.issuedLicense.findFirst({ where: { licenseId: issued.payload.licenseId, portalCustomerId: customer.id } });
	if (!row) return { ok: false, reason: "failed" };
	return { ok: true, license: licenseView(row), token: issued.token };
}

/** One of the customer's licences with its licence string, for download. Null when it is not theirs. */
export async function getCustomerLicense(customerId: string, id: string): Promise<{ license: PortalLicenseView; token: string } | null> {
	const row = await prisma.issuedLicense.findFirst({ where: { id, portalCustomerId: customerId } });
	if (!row) return null;
	const { decryptValue } = await import("@/utils/crypto");
	const token = decryptValue(row.token, { logErrors: false });
	if (!token) return null;
	return { license: licenseView(row), token };
}
