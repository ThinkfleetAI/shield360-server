// SHIELD: MSP partner — CE no-op stubs.
//
// Shared code imports this module. In EE the path alias resolves to the real
// implementation; in CE these stubs return safe defaults so partner features
// are inert.

/** A client organisation as seen from the partner dashboard. */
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

/** Aggregate counts across all client organisations. */
export type PartnerRollup = {
	totalClients: number;
	activeClients: number;
	suspendedClients: number;
	totalMembers: number;
};

/** White-label configuration and provisioning limits. */
export type PartnerConfig = {
	brandName: string | null;
	logoUrl: string | null;
	primaryColor: string | null;
	supportEmail: string | null;
	supportUrl: string | null;
	maxClients: number | null;
	maxSeatsPerClient: number | null;
};

/** Whether the given organisation is a partner. Always false in CE. */
export function isPartnerOrganisation(_organisationId: string): Promise<boolean> {
	return Promise.resolve(false);
}

/** Whether the user is a partner admin. Always false in CE. */
export function isPartnerAdmin(_organisationId: string, _userId: string): Promise<boolean> {
	return Promise.resolve(false);
}

/** Whether the user can view the partner dashboard. Always false in CE. */
export function canViewPartnerDashboard(_organisationId: string, _userId: string): Promise<boolean> {
	return Promise.resolve(false);
}

/** List client organisations. Always empty in CE. */
export function listClientOrganisations(_partnerOrgId: string, _userId: string): Promise<PartnerClient[]> {
	return Promise.resolve([]);
}

/** Aggregate metrics. All zeros in CE. */
export function getPartnerRollup(_partnerOrgId: string, _userId: string): Promise<PartnerRollup> {
	return Promise.resolve({ totalClients: 0, activeClients: 0, suspendedClients: 0, totalMembers: 0 });
}

/** Partner configuration. Null in CE. */
export function getPartnerConfig(_organisationId: string): Promise<PartnerConfig | null> {
	return Promise.resolve(null);
}
