// SHIELD: MSP partner — types shared across the EE partner module.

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

/** Cross-org security posture roll-up for the partner dashboard. */
export type PartnerSecurityRollup = {
	totalOpenAlerts: number;
	totalOpenCases: number;
	totalDetections7d: number;
	clientPostures: Array<{
		clientId: string;
		clientName: string;
		openAlerts: number;
		openCases: number;
		detections7d: number;
	}>;
};

/** Cross-org cost roll-up for the partner dashboard. */
export type PartnerCostRollup = {
	totalSpend30d: number;
	clientCosts: Array<{
		clientId: string;
		clientName: string;
		spend30d: number;
	}>;
};

/** Request body for provisioning a new client organisation. */
export type ProvisionClientRequest = {
	name: string;
};

/** Request body for updating partner configuration. */
export type UpdatePartnerConfigRequest = {
	brandName?: string | null;
	logoUrl?: string | null;
	primaryColor?: string | null;
	supportEmail?: string | null;
	supportUrl?: string | null;
	maxClients?: number | null;
	maxSeatsPerClient?: number | null;
};
