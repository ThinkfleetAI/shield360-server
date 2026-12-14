import type { PortalCustomer, Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { deploymentView, licenseView, activeDeploymentCount } from "@/lib/portal/deployments";
import { currentEntitlement, entitlementView, type EntitlementInput } from "@/lib/portal/entitlement";
import { revokeCustomerSessions, type PortalPrincipal } from "@/lib/portal/session";
import { portalUserView } from "@/lib/portal/team";
import type { PortalCustomerDetail, PortalCustomerStatus, PortalCustomerSummary, PortalMe } from "@/lib/portal/types";

// SHIELD: customer portal — customers, as super admins manage them, and the
// overview a signed-in customer sees.

export const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
export const MAX_CUSTOMER_NAME = 200;
export const MAX_NOTES = 2000;

export type CustomerInput = { name?: string; slug?: string; notes?: string | null; status?: PortalCustomerStatus };

export function parseCustomerInput(body: Record<string, unknown>, creating: boolean): [string, null] | [null, CustomerInput] {
	const m = getMessage();
	const input: CustomerInput = {};
	if (creating || body.name !== undefined) {
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name || name.length > MAX_CUSTOMER_NAME) return [m.PORTAL_ADMIN_INVALID_NAME, null];
		input.name = name;
	}
	if (creating) {
		const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
		if (!SLUG.test(slug)) return [m.PORTAL_ADMIN_INVALID_SLUG, null];
		input.slug = slug;
	} else if (body.slug !== undefined) {
		// The slug is in every licence issued: it does not change.
		return [m.PORTAL_ADMIN_SLUG_FIXED, null];
	}
	if (body.notes !== undefined) {
		if (body.notes !== null && (typeof body.notes !== "string" || body.notes.length > MAX_NOTES)) return [m.PORTAL_ADMIN_INVALID_NOTES, null];
		input.notes = typeof body.notes === "string" ? body.notes.trim() || null : null;
	}
	if (body.status !== undefined) {
		if (body.status !== "active" && body.status !== "suspended") return [m.PORTAL_ADMIN_INVALID_STATUS, null];
		input.status = body.status;
	}
	if (!creating && !Object.keys(input).length) return [m.PORTAL_INVALID_JSON, null];
	return [null, input];
}

async function summaryOf(row: PortalCustomer): Promise<PortalCustomerSummary> {
	const [entitlement, users, deployments, openTickets] = await Promise.all([
		currentEntitlement(row.id),
		prisma.portalUser.count({ where: { customerId: row.id } }),
		activeDeploymentCount(row.id),
		prisma.supportTicket.count({ where: { customerId: row.id, status: { notIn: ["resolved", "closed"] } } }),
	]);
	return {
		id: row.id,
		name: row.name,
		slug: row.slug,
		status: row.status === "suspended" ? "suspended" : "active",
		notes: row.notes,
		createdAt: row.createdAt.toISOString(),
		entitlement: entitlement ? entitlementView(entitlement) : null,
		users,
		deployments,
		openTickets,
	};
}

export async function listCustomers(): Promise<PortalCustomerSummary[]> {
	const rows = await prisma.portalCustomer.findMany({ orderBy: { name: "asc" }, take: 1000 });
	return Promise.all(rows.map(summaryOf));
}

export async function getCustomerDetail(id: string): Promise<PortalCustomerDetail | null> {
	const row = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!row) return null;
	const [summary, history, users, deployments, licenses] = await Promise.all([
		summaryOf(row),
		prisma.portalEntitlement.findMany({ where: { customerId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
		prisma.portalUser.findMany({ where: { customerId: id }, orderBy: { createdAt: "asc" }, take: 500 }),
		prisma.portalDeployment.findMany({
			where: { customerId: id },
			include: { issuedLicenses: { where: { portalCustomerId: id }, orderBy: { createdAt: "desc" }, take: 50 } },
			orderBy: { createdAt: "desc" },
			take: 500,
		}),
		prisma.issuedLicense.findMany({ where: { portalCustomerId: id }, orderBy: { createdAt: "desc" }, take: 500 }),
	]);
	return {
		...summary,
		entitlementHistory: history.map((entry) => entitlementView(entry)),
		userList: users.map(portalUserView),
		deploymentList: deployments.map(deploymentView),
		licenses: licenses.map(licenseView),
	};
}

export type CreateCustomerOutcome = { ok: true; customer: PortalCustomerSummary } | { ok: false; reason: "slug_taken" };

export async function createCustomer(input: CustomerInput, userId: string): Promise<CreateCustomerOutcome> {
	try {
		const row = await prisma.portalCustomer.create({
			data: { name: input.name as string, slug: input.slug as string, notes: input.notes ?? null, status: input.status ?? "active", createdByUserId: userId },
		});
		return { ok: true, customer: await summaryOf(row) };
	} catch (error) {
		// P2002: the unique slug is taken (checked by code, as the error class differs across Prisma builds).
		if ((error as { code?: unknown } | null)?.code === "P2002") return { ok: false, reason: "slug_taken" };
		throw error;
	}
}

export async function updateCustomer(id: string, input: CustomerInput): Promise<PortalCustomerSummary | null> {
	const row = await prisma.portalCustomer.findUnique({ where: { id } });
	if (!row) return null;
	const updated = await prisma.portalCustomer.update({
		where: { id },
		data: {
			...(input.name !== undefined ? { name: input.name } : {}),
			...(input.notes !== undefined ? { notes: input.notes } : {}),
			...(input.status !== undefined ? { status: input.status } : {}),
		},
	});
	// Suspending signs everyone out at once.
	if (input.status === "suspended" && row.status !== "suspended") await revokeCustomerSessions(id);
	return summaryOf(updated);
}

/** Replaces the customer's entitlement; the old one is kept as history. Null when there is no such customer. */
export async function replaceEntitlement(customerId: string, input: EntitlementInput, userId: string, now = new Date()) {
	const customer = await prisma.portalCustomer.findUnique({ where: { id: customerId } });
	if (!customer) return null;
	const [, created] = await prisma.$transaction([
		prisma.portalEntitlement.updateMany({ where: { customerId, supersededAt: null }, data: { supersededAt: now } }),
		prisma.portalEntitlement.create({
			data: {
				customerId,
				modules: input.modules as unknown as Prisma.InputJsonValue,
				seats: input.seats,
				startsAt: input.startsAt,
				endsAt: input.endsAt,
				maxDeployments: input.maxDeployments,
				maxCollectors: input.maxCollectors,
				features: input.features,
				registryAccess: input.registryAccess,
				trial: input.trial,
				createdByUserId: userId,
			},
		}),
	]);
	return entitlementView(created);
}

/** The portal overview for the signed-in person. */
export async function portalMe(principal: PortalPrincipal): Promise<PortalMe> {
	const [entitlement, deploymentsUsed] = await Promise.all([currentEntitlement(principal.customer.id), activeDeploymentCount(principal.customer.id)]);
	return {
		user: principal.user,
		customer: principal.customer,
		entitlement: entitlement ? entitlementView(entitlement) : null,
		deploymentsUsed,
	};
}
