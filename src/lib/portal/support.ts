import type { Prisma, PortalDeployment, PortalUser, SupportMessage, SupportTicket } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { isPortalId } from "@/lib/portal/http";
import { notifyCustomer, notifyStaff, type TicketEmailFacts } from "@/lib/portal/mail";
import {
	MAX_MESSAGE_BODY,
	MAX_SUBJECT,
	TICKET_CATEGORIES,
	TICKET_PRIORITIES,
	TICKET_STATUSES,
	type TicketCategory,
	type TicketMessageView,
	type TicketPriority,
	type TicketStatus,
	type TicketThread,
	type TicketView,
} from "@/lib/portal/types";

// SHIELD: customer portal — support tickets.
//
// Customers see their own customer's tickets only, and never an internal
// note: the portal queries filter `internal: false` in the database, so a
// note is not even loaded for a portal answer. Staff (platform
// administrators, in Settings → Super admin → Support) see everything.
//
// Email: staff hear about new tickets and customer replies; the customer's
// people on a ticket hear about staff replies and status changes. A failed
// email never fails the request.

type TicketRow = SupportTicket & {
	deployment?: PortalDeployment | null;
	createdBy?: PortalUser | null;
	customer?: { id: string; name: string } | null;
};

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T => typeof value === "string" && (list as readonly string[]).includes(value);

export function ticketView(row: TicketRow, admin = false): TicketView {
	return {
		id: row.id,
		number: row.number,
		subject: row.subject,
		status: isOneOf(TICKET_STATUSES, row.status) ? row.status : "open",
		priority: isOneOf(TICKET_PRIORITIES, row.priority) ? row.priority : "normal",
		category: isOneOf(TICKET_CATEGORIES, row.category) ? row.category : "other",
		deploymentId: row.deploymentId,
		deploymentName: row.deployment?.name ?? null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
		resolvedAt: row.resolvedAt?.toISOString() ?? null,
		createdBy: row.createdBy ? row.createdBy.name || row.createdBy.email : null,
		...(admin
			? { customerId: row.customerId, customerName: row.customer?.name ?? undefined, assignedToUserId: row.assignedToUserId }
			: {}),
	};
}

const TICKET_INCLUDE = { deployment: true, createdBy: true } as const;

const factsOf = (row: SupportTicket, customerName: string): TicketEmailFacts => ({ id: row.id, number: row.number, subject: row.subject, customerName });

// --------------------------------------------------------------- customer side

export type NewTicketInput = { subject: string; category: TicketCategory; priority: TicketPriority; body: string; deploymentId: string | null };

export function parseNewTicket(body: Record<string, unknown>): [string, null] | [null, NewTicketInput] {
	const m = getMessage();
	const subject = typeof body.subject === "string" ? body.subject.replace(/[\r\n\t]+/g, " ").trim() : "";
	if (!subject || subject.length > MAX_SUBJECT) return [m.PORTAL_TICKET_INVALID_SUBJECT, null];
	const category = body.category === undefined ? "question" : body.category;
	if (!isOneOf(TICKET_CATEGORIES, category)) return [m.PORTAL_TICKET_INVALID_CATEGORY, null];
	const priority = body.priority === undefined ? "normal" : body.priority;
	if (!isOneOf(TICKET_PRIORITIES, priority)) return [m.PORTAL_TICKET_INVALID_PRIORITY, null];
	const text = typeof body.body === "string" ? body.body.trim() : "";
	if (!text || text.length > MAX_MESSAGE_BODY) return [m.PORTAL_TICKET_INVALID_BODY, null];
	let deploymentId: string | null = null;
	if (body.deploymentId !== undefined && body.deploymentId !== null && body.deploymentId !== "") {
		if (!isPortalId(body.deploymentId)) return [m.PORTAL_TICKET_INVALID_DEPLOYMENT, null];
		deploymentId = body.deploymentId;
	}
	return [null, { subject, category, priority, body: text, deploymentId }];
}

export function parseMessageBody(body: Record<string, unknown>): string | null {
	const text = typeof body.body === "string" ? body.body.trim() : "";
	return text && text.length <= MAX_MESSAGE_BODY ? text : null;
}

export async function listCustomerTickets(customerId: string): Promise<TicketView[]> {
	const rows = await prisma.supportTicket.findMany({ where: { customerId }, include: TICKET_INCLUDE, orderBy: { updatedAt: "desc" }, take: 500 });
	return rows.map((row) => ticketView(row));
}

export type CreateTicketOutcome = { ok: true; ticket: TicketView } | { ok: false; reason: "bad_deployment" };

export async function createCustomerTicket(
	principal: { user: { id: string }; customer: { id: string; name: string } },
	input: NewTicketInput
): Promise<CreateTicketOutcome> {
	if (input.deploymentId) {
		const deployment = await prisma.portalDeployment.findFirst({ where: { id: input.deploymentId, customerId: principal.customer.id } });
		if (!deployment) return { ok: false, reason: "bad_deployment" };
	}
	const row = await prisma.supportTicket.create({
		data: {
			customerId: principal.customer.id,
			subject: input.subject,
			category: input.category,
			priority: input.priority,
			status: "open",
			deploymentId: input.deploymentId,
			createdByPortalUserId: principal.user.id,
			messages: { create: { authorType: "customer", portalUserId: principal.user.id, body: input.body, internal: false } },
		},
		include: TICKET_INCLUDE,
	});
	await notifyStaff("new_ticket", factsOf(row, principal.customer.name), input.body).catch(() => false);
	return { ok: true, ticket: ticketView(row) };
}

type MessageRow = SupportMessage & { portalUser?: PortalUser | null };

function messageView(row: MessageRow, admin: boolean, staffNames: Map<string, string>): TicketMessageView {
	const m = getMessage();
	const staff = row.authorType === "staff";
	return {
		id: row.id,
		authorType: staff ? "staff" : "customer",
		authorName: staff
			? admin
				? staffNames.get(row.staffUserId || "") ?? m.PORTAL_SUPPORT_STAFF_NAME
				: m.PORTAL_SUPPORT_STAFF_NAME
			: row.portalUser
				? row.portalUser.name || row.portalUser.email
				: null,
		body: row.body,
		createdAt: row.createdAt.toISOString(),
		...(admin ? { internal: row.internal } : {}),
	};
}

/** A customer's ticket with its public messages only. Null when it is not theirs. */
export async function getCustomerTicket(customerId: string, id: string): Promise<TicketThread | null> {
	const row = await prisma.supportTicket.findFirst({
		where: { id, customerId },
		include: { ...TICKET_INCLUDE, messages: { where: { internal: false }, include: { portalUser: true }, orderBy: { createdAt: "asc" }, take: 1000 } },
	});
	if (!row) return null;
	return { ...ticketView(row), messages: row.messages.map((message) => messageView(message, false, new Map())) };
}

/** A customer's reply. Reopens a resolved or closed ticket. Null when it is not theirs. */
export async function addCustomerMessage(
	principal: { user: { id: string }; customer: { id: string; name: string } },
	id: string,
	body: string
): Promise<TicketThread | null> {
	const ticket = await prisma.supportTicket.findFirst({ where: { id, customerId: principal.customer.id } });
	if (!ticket) return null;
	await prisma.$transaction([
		prisma.supportMessage.create({ data: { ticketId: ticket.id, authorType: "customer", portalUserId: principal.user.id, body, internal: false } }),
		prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: "waiting_on_shield360", resolvedAt: null } }),
	]);
	await notifyStaff("customer_reply", factsOf(ticket, principal.customer.name), body).catch(() => false);
	return getCustomerTicket(principal.customer.id, ticket.id);
}

/** A customer closes or reopens their ticket. Null when it is not theirs. */
export async function setCustomerTicketOpen(customerId: string, id: string, open: boolean): Promise<TicketThread | null> {
	const ticket = await prisma.supportTicket.findFirst({ where: { id, customerId } });
	if (!ticket) return null;
	await prisma.supportTicket.update({
		where: { id: ticket.id },
		data: open ? { status: "open", resolvedAt: null } : { status: "closed", resolvedAt: ticket.resolvedAt ?? new Date() },
	});
	return getCustomerTicket(customerId, ticket.id);
}

// ------------------------------------------------------------------ staff side

export type TicketFilters = { status?: TicketStatus; priority?: TicketPriority; customerId?: string; assignedToUserId?: string; open?: boolean };

export function parseTicketFilters(params: URLSearchParams): TicketFilters | null {
	const filters: TicketFilters = {};
	const status = params.get("status");
	if (status) {
		if (status === "active") filters.open = true;
		else if (isOneOf(TICKET_STATUSES, status)) filters.status = status;
		else return null;
	}
	const priority = params.get("priority");
	if (priority) {
		if (!isOneOf(TICKET_PRIORITIES, priority)) return null;
		filters.priority = priority;
	}
	for (const key of ["customerId", "assignedToUserId"] as const) {
		const value = params.get(key);
		if (!value) continue;
		if (!isPortalId(value)) return null;
		filters[key] = value;
	}
	return filters;
}

export async function listAllTickets(filters: TicketFilters): Promise<TicketView[]> {
	const where: Prisma.SupportTicketWhereInput = {
		...(filters.status ? { status: filters.status } : {}),
		...(filters.open ? { status: { notIn: ["resolved", "closed"] } } : {}),
		...(filters.priority ? { priority: filters.priority } : {}),
		...(filters.customerId ? { customerId: filters.customerId } : {}),
		...(filters.assignedToUserId ? { assignedToUserId: filters.assignedToUserId } : {}),
	};
	const rows = await prisma.supportTicket.findMany({
		where,
		include: { ...TICKET_INCLUDE, customer: { select: { id: true, name: true } } },
		orderBy: { updatedAt: "desc" },
		take: 500,
	});
	return rows.map((row) => ticketView(row, true));
}

async function staffNamesOf(ids: (string | null)[]): Promise<Map<string, string>> {
	const wanted = Array.from(new Set(ids.filter((id): id is string => Boolean(id))));
	if (!wanted.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, email: true, name: true } });
	return new Map(users.map((user) => [user.id, user.name || user.email || user.id]));
}

/** Any ticket, with internal notes, for staff. */
export async function getStaffTicket(id: string): Promise<TicketThread | null> {
	const row = await prisma.supportTicket.findUnique({
		where: { id },
		include: {
			...TICKET_INCLUDE,
			customer: { select: { id: true, name: true } },
			messages: { include: { portalUser: true }, orderBy: { createdAt: "asc" }, take: 1000 },
		},
	});
	if (!row) return null;
	const names = await staffNamesOf(row.messages.map((message) => message.staffUserId));
	return { ...ticketView(row, true), messages: row.messages.map((message) => messageView(message, true, names)) };
}

/** The customer's people to tell about a ticket: whoever opened it or wrote on it, still active. */
async function participantsOf(ticketId: string, customerId: string): Promise<string[]> {
	const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, select: { createdByPortalUserId: true } });
	const writers = await prisma.supportMessage.findMany({ where: { ticketId, authorType: "customer", portalUserId: { not: null } }, select: { portalUserId: true } });
	const ids = Array.from(new Set([ticket?.createdByPortalUserId, ...writers.map((w) => w.portalUserId)].filter((id): id is string => Boolean(id))));
	if (!ids.length) return [];
	const people = await prisma.portalUser.findMany({ where: { id: { in: ids }, customerId, status: "active" }, select: { email: true } });
	return people.map((person) => person.email);
}

export async function addStaffMessage(staffUserId: string, id: string, body: string, internal: boolean): Promise<TicketThread | null> {
	const ticket = await prisma.supportTicket.findUnique({ where: { id }, include: { customer: { select: { name: true } } } });
	if (!ticket) return null;
	await prisma.$transaction([
		prisma.supportMessage.create({ data: { ticketId: ticket.id, authorType: "staff", staffUserId, body, internal } }),
		...(internal ? [] : [prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: "waiting_on_customer" } })]),
	]);
	if (!internal) {
		const to = await participantsOf(ticket.id, ticket.customerId);
		await notifyCustomer("staff_reply", factsOf(ticket, ticket.customer?.name || ""), to, body).catch(() => false);
	}
	return getStaffTicket(ticket.id);
}

export type StaffTicketUpdate = { status?: TicketStatus; priority?: TicketPriority; assignedToUserId?: string | null };

export function parseStaffTicketUpdate(body: Record<string, unknown>): [string, null] | [null, StaffTicketUpdate] {
	const m = getMessage();
	const update: StaffTicketUpdate = {};
	if (body.status !== undefined) {
		if (!isOneOf(TICKET_STATUSES, body.status)) return [m.PORTAL_TICKET_INVALID_STATUS, null];
		update.status = body.status;
	}
	if (body.priority !== undefined) {
		if (!isOneOf(TICKET_PRIORITIES, body.priority)) return [m.PORTAL_TICKET_INVALID_PRIORITY, null];
		update.priority = body.priority;
	}
	if (body.assignedToUserId !== undefined) {
		if (body.assignedToUserId !== null && !isPortalId(body.assignedToUserId)) return [m.PORTAL_TICKET_INVALID_ASSIGNEE, null];
		update.assignedToUserId = body.assignedToUserId as string | null;
	}
	if (!Object.keys(update).length) return [m.PORTAL_INVALID_JSON, null];
	return [null, update];
}

export async function updateStaffTicket(id: string, update: StaffTicketUpdate): Promise<TicketThread | null> {
	const ticket = await prisma.supportTicket.findUnique({ where: { id }, include: { customer: { select: { name: true } } } });
	if (!ticket) return null;
	const resolving = update.status === "resolved" || update.status === "closed";
	await prisma.supportTicket.update({
		where: { id: ticket.id },
		data: {
			...update,
			...(update.status ? { resolvedAt: resolving ? ticket.resolvedAt ?? new Date() : null } : {}),
		},
	});
	if (update.status && update.status !== ticket.status) {
		const to = await participantsOf(ticket.id, ticket.customerId);
		await notifyCustomer("status_change", factsOf(ticket, ticket.customer?.name || ""), to, getMessage().PORTAL_TICKET_STATUS(update.status)).catch(() => false);
	}
	return getStaffTicket(ticket.id);
}
