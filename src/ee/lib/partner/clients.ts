// SHIELD: MSP partner — client organisation management.

import { isPartnerOrganisation, isPartnerAdmin } from "@/ee/lib/partner/access";

const db = async () => (await import("@/lib/prisma")).default;

export type PartnerClient = {
	id: string;
	name: string;
	slug: string;
	status: "active" | "suspended";
	memberCount: number;
	projectCount: number;
	createdAt: string;
	suspendedAt: string | null;
};

export type PartnerRollup = {
	totalClients: number;
	activeClients: number;
	suspendedClients: number;
	totalMembers: number;
};

/**
 * List all client organisations managed by a partner.
 */
export async function listClientOrganisations(
	partnerOrgId: string,
	userId: string
): Promise<PartnerClient[]> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}
	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const clients = await prisma.organisation.findMany({
		where: { partnerOrganisationId: partnerOrgId },
		include: {
			_count: {
				select: { members: true, projects: true },
			},
		},
		orderBy: { createdAt: "desc" },
	});

	return clients.map((c) => ({
		id: c.id,
		name: c.name,
		slug: c.slug,
		status: c.partnerSuspendedAt ? "suspended" : "active",
		memberCount: c._count.members,
		projectCount: c._count.projects,
		createdAt: c.createdAt.toISOString(),
		suspendedAt: c.partnerSuspendedAt?.toISOString() ?? null,
	}));
}

/**
 * Aggregate metrics across all client organisations.
 */
export async function getPartnerRollup(
	partnerOrgId: string,
	userId: string
): Promise<PartnerRollup> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}
	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const clients = await prisma.organisation.findMany({
		where: { partnerOrganisationId: partnerOrgId },
		include: {
			_count: { select: { members: true } },
		},
	});

	const totalClients = clients.length;
	const suspendedClients = clients.filter((c) => c.partnerSuspendedAt !== null).length;
	const activeClients = totalClients - suspendedClients;
	const totalMembers = clients.reduce((sum, c) => sum + c._count.members, 0);

	return { totalClients, activeClients, suspendedClients, totalMembers };
}

/**
 * Provision a new client organisation under a partner.
 */
export async function provisionClientOrganisation(
	partnerOrgId: string,
	userId: string,
	clientName: string
): Promise<{ id: string; name: string; slug: string }> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}
	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const trimmedName = clientName.trim();
	if (trimmedName.length < 1 || trimmedName.length > 120) {
		throw new Error("Organization name must be between 1 and 120 characters.");
	}

	// Enforce provisioning limits.
	const config = await prisma.partnerOrganization.findUnique({
		where: { organisationId: partnerOrgId },
		select: { maxClients: true },
	});
	if (config?.maxClients !== null && config?.maxClients !== undefined) {
		const currentCount = await prisma.organisation.count({
			where: { partnerOrganisationId: partnerOrgId },
		});
		if (currentCount >= config.maxClients) {
			throw new Error(`Client limit reached (${config.maxClients}). Contact your account manager to increase it.`);
		}
	}

	const baseSlug = trimmedName
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "");

	let slug = "";
	for (let attempt = 0; attempt < 10; attempt++) {
		const suffix = Math.random().toString(36).substring(2, 8);
		const candidate = `${baseSlug || "client"}-${suffix}`;
		const existing = await prisma.organisation.findUnique({
			where: { slug: candidate },
			select: { id: true },
		});
		if (!existing) {
			slug = candidate;
			break;
		}
	}
	if (!slug) throw new Error("Unable to generate a unique slug.");

	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { id: true, email: true },
	});
	if (!user) throw new Error("User not found.");

	const org = await prisma.organisation.create({
		data: {
			name: trimmedName,
			slug,
			createdByUserId: userId,
			partnerOrganisationId: partnerOrgId,
			projects: {
				create: {
					name: "Default Project",
					slug: "default",
					isDefault: true,
				},
			},
		},
		include: { projects: true },
	});

	const membership = await prisma.organisationUser.create({
		data: {
			organisationId: org.id,
			userId,
			role: "owner",
			isCurrent: false,
		},
	});
	if (org.projects[0]) {
		await prisma.projectUser.create({
			data: {
				projectId: org.projects[0].id,
				organisationUserId: membership.id,
				userId,
			},
		});
	}

	const { setUpHostedOrganisation } = await import("@/lib/base316/organisation-setup");
	await setUpHostedOrganisation({ id: org.id, name: org.name, email: user.email });

	const { provisionsAtCreation } = await import("@/lib/tenancy/provision-policy");
	if (org.projects[0] && (await provisionsAtCreation(org.id))) {
		const { tryProvisionTenantDatabase } = await import("@/lib/tenancy/provision");
		await tryProvisionTenantDatabase({ projectId: org.projects[0].id, userId });
	}

	return { id: org.id, name: org.name, slug: org.slug };
}

/**
 * Suspend a client organisation. Members lose access until reactivated.
 */
export async function suspendClientOrganisation(
	partnerOrgId: string,
	clientOrgId: string,
	userId: string
): Promise<void> {
	const prisma = await db();

	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const client = await prisma.organisation.findUnique({
		where: { id: clientOrgId },
		select: { partnerOrganisationId: true, partnerSuspendedAt: true },
	});
	if (!client || client.partnerOrganisationId !== partnerOrgId) {
		throw new Error("Not a client of this partner.");
	}
	if (client.partnerSuspendedAt) return;

	await prisma.organisation.update({
		where: { id: clientOrgId },
		data: { partnerSuspendedAt: new Date() },
	});
}

/**
 * Reactivate a suspended client organisation.
 */
export async function reactivateClientOrganisation(
	partnerOrgId: string,
	clientOrgId: string,
	userId: string
): Promise<void> {
	const prisma = await db();

	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const client = await prisma.organisation.findUnique({
		where: { id: clientOrgId },
		select: { partnerOrganisationId: true },
	});
	if (!client || client.partnerOrganisationId !== partnerOrgId) {
		throw new Error("Not a client of this partner.");
	}

	await prisma.organisation.update({
		where: { id: clientOrgId },
		data: { partnerSuspendedAt: null },
	});
}


/**
 * Delete a client organisation permanently.
 * The organisation must be suspended first; active clients cannot be deleted.
 */
export async function deleteClientOrganisation(
	partnerOrgId: string,
	clientOrgId: string,
	userId: string
): Promise<void> {
	const prisma = await db();

	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const client = await prisma.organisation.findUnique({
		where: { id: clientOrgId },
		select: { partnerOrganisationId: true, partnerSuspendedAt: true },
	});
	if (!client || client.partnerOrganisationId !== partnerOrgId) {
		throw new Error("Not a client of this partner.");
	}
	if (!client.partnerSuspendedAt) {
		throw new Error("Suspend the client organization before deleting it.");
	}

	// Mark for deletion with a 30-day grace period (same as org termination).
	await prisma.organisation.update({
		where: { id: clientOrgId },
		data: {
			terminatedAt: new Date(),
			terminationReason: "partner_deleted",
			terminatedByUserId: userId,
			deletionScheduledFor: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
		},
	});
}

/**
 * Read the partner's white-label configuration and provisioning limits.
 */
export async function getPartnerConfig(
	partnerOrgId: string,
	userId: string
): Promise<{
	brandName: string | null;
	logoUrl: string | null;
	primaryColor: string | null;
	supportEmail: string | null;
	supportUrl: string | null;
	maxClients: number | null;
	maxSeatsPerClient: number | null;
} | null> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) return null;

	const { canViewPartnerDashboard } = await import("@/ee/lib/partner/access");
	if (!(await canViewPartnerDashboard(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const config = await prisma.partnerOrganization.findUnique({
		where: { organisationId: partnerOrgId },
	});
	if (!config) return null;

	return {
		brandName: config.brandName,
		logoUrl: config.logoUrl,
		primaryColor: config.primaryColor,
		supportEmail: config.supportEmail,
		supportUrl: config.supportUrl,
		maxClients: config.maxClients,
		maxSeatsPerClient: config.maxSeatsPerClient,
	};
}

/**
 * Update the partner's white-label configuration and provisioning limits.
 */
export async function updatePartnerConfig(
	partnerOrgId: string,
	userId: string,
	data: {
		brandName?: string | null;
		logoUrl?: string | null;
		primaryColor?: string | null;
		supportEmail?: string | null;
		supportUrl?: string | null;
		maxClients?: number | null;
		maxSeatsPerClient?: number | null;
	}
): Promise<void> {
	const prisma = await db();

	if (!(await isPartnerAdmin(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}
	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}

	// Validate color format if provided.
	if (data.primaryColor !== undefined && data.primaryColor !== null) {
		if (!/^#[0-9a-fA-F]{6}$/.test(data.primaryColor)) {
			throw new Error("Primary color must be a hex color like #1a73e8.");
		}
	}

	// Validate limits are non-negative.
	if (data.maxClients !== undefined && data.maxClients !== null && data.maxClients < 0) {
		throw new Error("Max clients must be a positive number.");
	}
	if (data.maxSeatsPerClient !== undefined && data.maxSeatsPerClient !== null && data.maxSeatsPerClient < 0) {
		throw new Error("Max seats per client must be a positive number.");
	}

	await prisma.partnerOrganization.upsert({
		where: { organisationId: partnerOrgId },
		update: {
			...(data.brandName !== undefined && { brandName: data.brandName }),
			...(data.logoUrl !== undefined && { logoUrl: data.logoUrl }),
			...(data.primaryColor !== undefined && { primaryColor: data.primaryColor }),
			...(data.supportEmail !== undefined && { supportEmail: data.supportEmail }),
			...(data.supportUrl !== undefined && { supportUrl: data.supportUrl }),
			...(data.maxClients !== undefined && { maxClients: data.maxClients }),
			...(data.maxSeatsPerClient !== undefined && { maxSeatsPerClient: data.maxSeatsPerClient }),
		},
		create: {
			organisationId: partnerOrgId,
			brandName: data.brandName ?? null,
			logoUrl: data.logoUrl ?? null,
			primaryColor: data.primaryColor ?? null,
			supportEmail: data.supportEmail ?? null,
			supportUrl: data.supportUrl ?? null,
			maxClients: data.maxClients ?? null,
			maxSeatsPerClient: data.maxSeatsPerClient ?? null,
		},
	});
}

/**
 * Cross-org security posture roll-up: open alerts and open incidents per client.
 * Uses Prisma aggregation over the partner's client organisations. Detections
 * come from ClickHouse so they are omitted here (the caller merges them).
 */
export async function getPartnerSecurityRollup(
	partnerOrgId: string,
	userId: string
): Promise<{
	totalOpenAlerts: number;
	totalOpenCases: number;
	clientPostures: Array<{
		clientId: string;
		clientName: string;
		openAlerts: number;
		openCases: number;
	}>;
}> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}

	const { canViewPartnerDashboard } = await import("@/ee/lib/partner/access");
	if (!(await canViewPartnerDashboard(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	const clients = await prisma.organisation.findMany({
		where: { partnerOrganisationId: partnerOrgId, partnerSuspendedAt: null },
		select: {
			id: true,
			name: true,
			_count: {
				select: {
					alertEvents: { where: { acknowledgedAt: null } },
					incidents: { where: { resolvedAt: null } },
				},
			},
		},
	});

	let totalOpenAlerts = 0;
	let totalOpenCases = 0;
	const clientPostures = clients.map((c) => {
		const openAlerts = c._count.alertEvents;
		const openCases = c._count.incidents;
		totalOpenAlerts += openAlerts;
		totalOpenCases += openCases;
		return { clientId: c.id, clientName: c.name, openAlerts, openCases };
	});

	return { totalOpenAlerts, totalOpenCases, clientPostures };
}

/**
 * Cross-org cost roll-up: total AI spend in the last 30 days per client.
 * Reads from the HostedUsage table (SaaS only).
 */
export async function getPartnerCostRollup(
	partnerOrgId: string,
	userId: string
): Promise<{
	totalSpend30d: number;
	clientCosts: Array<{ clientId: string; clientName: string; spend30d: number }>;
}> {
	const prisma = await db();

	if (!(await isPartnerOrganisation(partnerOrgId))) {
		throw new Error("Not a partner organization.");
	}

	const { canViewPartnerDashboard } = await import("@/ee/lib/partner/access");
	if (!(await canViewPartnerDashboard(partnerOrgId, userId))) {
		throw new Error("Not authorized.");
	}

	// Build the current and previous month's period strings for a 30-day window.
	const now = new Date();
	const currentPeriod = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
	const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
	const prevPeriod = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;

	const clients = await prisma.organisation.findMany({
		where: { partnerOrganisationId: partnerOrgId, partnerSuspendedAt: null },
		select: {
			id: true,
			name: true,
			hostedUsage: {
				where: { period: { in: [currentPeriod, prevPeriod] } },
				select: { platformAiCostUsd: true },
			},
		},
	});

	let totalSpend30d = 0;
	const clientCosts = clients.map((c) => {
		const spend30d = c.hostedUsage.reduce((sum, u) => sum + (u.platformAiCostUsd ?? 0), 0);
		totalSpend30d += spend30d;
		return { clientId: c.id, clientName: c.name, spend30d };
	});

	return { totalSpend30d, clientCosts };
}
