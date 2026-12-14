import type { PortalAccessRequest } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withinPortalLimits } from "@/lib/portal/auth";
import { createCustomer, parseCustomerInput } from "@/lib/portal/customers";
import { emailOf, isPortalId } from "@/lib/portal/http";
import { notifyAccessRequest } from "@/lib/portal/mail";
import { invitePortalUser } from "@/lib/portal/team";
import { PORTAL_ROLES, type PortalAccessRequestView, type PortalRole, type PortalUserView } from "@/lib/portal/types";

// SHIELD: customer portal — "Request access" on the public sign-in page.
//
// - Anyone may ask; the answer is always the same "thanks, we'll be in touch",
//   whether the request was stored, dropped by the honeypot, rate limited
//   (per IP and per address, the sign-in limiter) or a repeat of a pending one.
//   Only a malformed body or an invalid field gets a 400, which says nothing
//   about anyone else.
// - A request is never an account. A super admin approves it — which invites
//   the requester through the normal invite path (team.ts invitePortalUser) —
//   or declines it.
// - Super admins (SHIELD360_PLATFORM_ADMINS) are emailed about each new one.

export const MAX_REQUEST_NAME = 120;
export const MAX_REQUEST_COMPANY = 200;
export const MAX_REQUEST_MESSAGE = 2000;
/** The form's hidden field. A person never fills it; a form-filling bot does. */
export const HONEYPOT_FIELD = "website";

export type AccessRequestInput = { name: string; email: string; company: string; message: string | null };

/** The public form's body: the input, "honeypot" (drop it quietly), or the message saying what is wrong. */
export function parseAccessRequest(body: Record<string, unknown>): [string, null] | [null, AccessRequestInput | "honeypot"] {
	const m = getMessage();
	const trap = body[HONEYPOT_FIELD];
	if (trap !== undefined && trap !== null && trap !== "") return [null, "honeypot"];
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > MAX_REQUEST_NAME) return [m.PORTAL_REQUEST_INVALID_NAME, null];
	const email = emailOf(body.email);
	if (!email) return [m.PORTAL_INVALID_EMAIL, null];
	const company = typeof body.company === "string" ? body.company.trim() : "";
	if (!company || company.length > MAX_REQUEST_COMPANY) return [m.PORTAL_REQUEST_INVALID_COMPANY, null];
	let message: string | null = null;
	if (body.message !== undefined && body.message !== null) {
		if (typeof body.message !== "string" || body.message.trim().length > MAX_REQUEST_MESSAGE) return [m.PORTAL_REQUEST_INVALID_MESSAGE, null];
		message = body.message.trim() || null;
	}
	return [null, { name, email, company, message }];
}

export type SubmitOutcome = "stored" | "rate_limited" | "duplicate";

/**
 * Stores a request and emails the super admins, unless the IP or address is
 * over its limit or the address already has a pending request. The caller
 * answers the same whatever this returns.
 */
export async function submitAccessRequest(input: AccessRequestInput, ip: string | null): Promise<SubmitOutcome> {
	if (!(await withinPortalLimits("request", input.email, ip))) return "rate_limited";
	const pending = await prisma.portalAccessRequest.findFirst({ where: { email: input.email, status: "pending" } });
	if (pending) return "duplicate";
	const row = await prisma.portalAccessRequest.create({
		data: { name: input.name, email: input.email, company: input.company, message: input.message, status: "pending", createdIp: ip },
	});
	await notifyAccessRequest(row).catch(() => false);
	return "stored";
}

export function accessRequestView(row: PortalAccessRequest): PortalAccessRequestView {
	return {
		id: row.id,
		name: row.name,
		email: row.email,
		company: row.company,
		message: row.message,
		status: row.status === "approved" ? "approved" : row.status === "declined" ? "declined" : "pending",
		customerId: row.customerId,
		decidedAt: row.decidedAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

export async function listAccessRequests(filter: "pending" | "all"): Promise<PortalAccessRequestView[]> {
	const rows = await prisma.portalAccessRequest.findMany({
		where: filter === "pending" ? { status: "pending" } : {},
		orderBy: { createdAt: "desc" },
		take: 500,
	});
	return rows.map(accessRequestView);
}

export type Decision =
	| { action: "decline" }
	| { action: "approve"; role: PortalRole; target: { kind: "existing"; customerId: string } | { kind: "new"; name: string; slug: string } };

/** A super admin's decision body, checked; or the message saying what is wrong. */
export function parseDecision(body: Record<string, unknown>): [string, null] | [null, Decision] {
	const m = getMessage();
	if (body.action === "decline") return [null, { action: "decline" }];
	if (body.action !== "approve") return [m.PORTAL_ADMIN_REQUEST_INVALID_ACTION, null];
	const role = body.role === undefined ? "owner" : body.role;
	if (typeof role !== "string" || !(PORTAL_ROLES as readonly string[]).includes(role)) return [m.PORTAL_TEAM_INVALID_ROLE, null];
	if (body.customerId !== undefined && body.customerId !== null) {
		if (body.newCustomer !== undefined && body.newCustomer !== null) return [m.PORTAL_ADMIN_REQUEST_INVALID_TARGET, null];
		if (!isPortalId(body.customerId)) return [m.PORTAL_ADMIN_REQUEST_INVALID_TARGET, null];
		return [null, { action: "approve", role: role as PortalRole, target: { kind: "existing", customerId: body.customerId } }];
	}
	const fresh = body.newCustomer;
	if (!fresh || typeof fresh !== "object" || Array.isArray(fresh)) return [m.PORTAL_ADMIN_REQUEST_INVALID_TARGET, null];
	const [error, input] = parseCustomerInput(fresh as Record<string, unknown>, true);
	if (error || !input) return [error as string, null];
	return [null, { action: "approve", role: role as PortalRole, target: { kind: "new", name: input.name as string, slug: input.slug as string } }];
}

export type DecisionOutcome =
	| { ok: true; request: PortalAccessRequestView; customerId: string | null; createdCustomer: boolean; user?: PortalUserView; emailed?: boolean; link?: string | null }
	| { ok: false; reason: "not_found" | "decided" | "customer_not_found" | "slug_taken" | "already_member" | "unavailable" };

/**
 * Applies a decision. The request is claimed first (pending → decided in one
 * conditional write), so two super admins deciding at once cannot both act;
 * if the approval then fails, the claim is released and it stays pending.
 */
export async function decideAccessRequest(
	id: string,
	decision: Decision,
	admin: { id: string },
	inviterName: string,
	ip: string | null,
	now = new Date()
): Promise<DecisionOutcome> {
	const row = await prisma.portalAccessRequest.findUnique({ where: { id } });
	if (!row) return { ok: false, reason: "not_found" };
	if (row.status !== "pending") return { ok: false, reason: "decided" };
	const status = decision.action === "approve" ? "approved" : "declined";
	const claimed = await prisma.portalAccessRequest.updateMany({ where: { id, status: "pending" }, data: { status, decidedByUserId: admin.id, decidedAt: now } });
	if (claimed.count !== 1) return { ok: false, reason: "decided" };
	const release = () => prisma.portalAccessRequest.updateMany({ where: { id, status }, data: { status: "pending", decidedByUserId: null, decidedAt: null } });

	if (decision.action === "decline") {
		const declined = await prisma.portalAccessRequest.findUnique({ where: { id } });
		return { ok: true, request: accessRequestView(declined ?? row), customerId: null, createdCustomer: false };
	}

	try {
		// One portal account per address: refuse before creating a customer that would be left empty.
		const existingUser = await prisma.portalUser.findUnique({ where: { email: row.email } });
		let customer: { id: string; name: string } | null = null;
		let createdCustomer = false;
		if (decision.target.kind === "existing") {
			customer = await prisma.portalCustomer.findUnique({ where: { id: decision.target.customerId } });
			if (!customer) {
				await release();
				return { ok: false, reason: "customer_not_found" };
			}
		} else {
			if (existingUser) {
				await release();
				return { ok: false, reason: "unavailable" };
			}
			const created = await createCustomer({ name: decision.target.name, slug: decision.target.slug }, admin.id);
			if (!created.ok) {
				await release();
				return { ok: false, reason: "slug_taken" };
			}
			customer = { id: created.customer.id, name: created.customer.name };
			createdCustomer = true;
		}
		// The existing invite path: an invited account and an emailed, single-use link.
		const invite = await invitePortalUser(customer, { email: row.email, name: row.name, role: decision.role }, inviterName, ip);
		if (!invite.ok) {
			await release();
			return { ok: false, reason: invite.reason };
		}
		const updated = await prisma.portalAccessRequest.update({ where: { id }, data: { customerId: customer.id } });
		return { ok: true, request: accessRequestView(updated), customerId: customer.id, createdCustomer, user: invite.user, emailed: invite.emailed, link: invite.link };
	} catch (error) {
		await release().catch(() => undefined);
		throw error;
	}
}
