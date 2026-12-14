// SHIELD: customer portal — shapes shared by the portal routes, the portal
// pages and the super admin screens. Types and constants only: safe to import
// from client components.

import type { ModuleId } from "@/lib/modules/catalog";

export const PORTAL_ROLES = ["owner", "member"] as const;
export type PortalRole = (typeof PORTAL_ROLES)[number];

export const PORTAL_USER_STATUSES = ["invited", "active", "disabled"] as const;
export type PortalUserStatus = (typeof PORTAL_USER_STATUSES)[number];

export const PORTAL_CUSTOMER_STATUSES = ["active", "suspended"] as const;
export type PortalCustomerStatus = (typeof PORTAL_CUSTOMER_STATUSES)[number];

export const DEPLOYMENT_ENVIRONMENTS = ["production", "staging", "development", "other"] as const;
export type DeploymentEnvironment = (typeof DEPLOYMENT_ENVIRONMENTS)[number];

export const TICKET_STATUSES = ["open", "waiting_on_customer", "waiting_on_shield360", "resolved", "closed"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];

export const TICKET_CATEGORIES = ["install", "licensing", "billing", "bug", "question", "other"] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const MAX_MESSAGE_BODY = 20_000;
export const MAX_SUBJECT = 200;

export type EntitlementModule = { id: ModuleId; seats?: number };

export type EntitlementStatus = "active" | "scheduled" | "expired" | "none";

export type EntitlementView = {
	id: string;
	modules: EntitlementModule[];
	seats: number;
	startsAt: string;
	endsAt: string;
	maxDeployments: number;
	/** The machine collector limit its licences carry; null for none. */
	maxCollectors: number | null;
	features: string[];
	registryAccess: boolean;
	/** SHIELD: a trial; its licences are trial licences. */
	trial: boolean;
	supersededAt: string | null;
	createdAt: string;
	status: EntitlementStatus;
	/** Whole days until endsAt; 0 once it has passed. */
	daysLeft: number;
};

export type PortalMe = {
	user: { id: string; email: string; name: string | null; role: PortalRole };
	customer: { id: string; name: string; slug: string };
	entitlement: EntitlementView | null;
	deploymentsUsed: number;
};

export type PortalDeploymentView = {
	id: string;
	deploymentId: string;
	name: string;
	environment: DeploymentEnvironment;
	createdAt: string;
	archivedAt: string | null;
	licenseCount: number;
	latestLicense: PortalLicenseView | null;
};

export type PortalLicenseView = {
	id: string;
	licenseId: string;
	seats: number;
	modules: EntitlementModule[] | null;
	features: string[];
	notBefore: string;
	expiresAt: string;
	createdAt: string;
	revokedAt: string | null;
	deploymentId: string | null;
	status: "active" | "scheduled" | "expired" | "revoked";
	/** SHIELD: a trial licence. */
	trial: boolean;
};

export type ReleaseVariant = { tag: string; pushedAt: string | null; sizeBytes: number | null };

export type Release = {
	version: string;
	platform: ReleaseVariant | null;
	allInOne: ReleaseVariant | null;
	/** Moving tags pointing at this version: "2.1", "stable". */
	aliases: string[];
};

export type ReleaseList =
	| { state: "ready"; registry: string; repository: string; releases: Release[]; registryLogin: RegistryLoginState }
	| { state: "unavailable"; registry: string; repository: string; registryLogin: RegistryLoginState };

/** Whether "Get registry login" can work for this customer, and if not, why. */
export type RegistryLoginState = "available" | "not_configured" | "no_entitlement" | "no_registry_access";

export type RegistryLogin = {
	registry: string;
	username: string;
	password: string;
	expiresAt: string;
	command: string;
};

export type TicketMessageView = {
	id: string;
	authorType: "customer" | "staff";
	authorName: string | null;
	body: string;
	createdAt: string;
	/** Present only in super admin answers. */
	internal?: boolean;
};

export type TicketView = {
	id: string;
	number: number;
	subject: string;
	status: TicketStatus;
	priority: TicketPriority;
	category: TicketCategory;
	deploymentId: string | null;
	deploymentName: string | null;
	createdAt: string;
	updatedAt: string;
	resolvedAt: string | null;
	createdBy: string | null;
	/** Super admin answers only. */
	customerId?: string;
	customerName?: string;
	assignedToUserId?: string | null;
};

export type TicketThread = TicketView & { messages: TicketMessageView[] };

export type PortalUserView = {
	id: string;
	email: string;
	name: string | null;
	role: PortalRole;
	status: PortalUserStatus;
	lastLoginAt: string | null;
	createdAt: string;
};

export type PortalCustomerSummary = {
	id: string;
	name: string;
	slug: string;
	status: PortalCustomerStatus;
	notes: string | null;
	createdAt: string;
	entitlement: EntitlementView | null;
	users: number;
	deployments: number;
	openTickets: number;
};

export const ACCESS_REQUEST_STATUSES = ["pending", "approved", "declined"] as const;
export type AccessRequestStatus = (typeof ACCESS_REQUEST_STATUSES)[number];

/** A request for portal access from the public sign-in page (super admin answers only). */
export type PortalAccessRequestView = {
	id: string;
	name: string;
	email: string;
	company: string;
	message: string | null;
	status: AccessRequestStatus;
	customerId: string | null;
	decidedAt: string | null;
	createdAt: string;
};

export type PortalCustomerDetail = PortalCustomerSummary & {
	entitlementHistory: EntitlementView[];
	userList: PortalUserView[];
	deploymentList: PortalDeploymentView[];
	licenses: PortalLicenseView[];
};
