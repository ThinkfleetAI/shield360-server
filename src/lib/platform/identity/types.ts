// What identity and security connectors say about people and devices, in one
// shape whatever the source. Fields a source does not have stay empty.

export type DirectoryPerson = {
	externalId: string;
	upn: string;
	email: string;
	/** The on-premises / OS account name, when the directory knows it. */
	accountName: string;
	displayName: string;
	department: string;
	jobTitle: string;
	managerName: string;
	managerUpn: string;
	office: string;
	employeeId: string;
	enabled: boolean;
};

export type RiskLevel = "" | "none" | "low" | "medium" | "high" | "critical";

export type DirectoryDevice = {
	externalId: string;
	hostName: string;
	serial: string;
	os: string;
	osVersion: string;
	/** The device's assigned owner (Intune's primary user). */
	primaryUser: string;
	/** Who was last signed in, as the security tool saw it. */
	lastUser: string;
	lastSeen: string | null;
	compliance: string;
	health: string;
	riskLevel: RiskLevel;
	riskScore: number;
	openAlerts: number;
	criticalVulns: number;
	severeVulns: number;
	apps: string[];
};

export type SyncResult = { people: DirectoryPerson[]; devices: DirectoryDevice[] };

export const emptyPerson = (externalId: string): DirectoryPerson => ({
	externalId,
	upn: "",
	email: "",
	accountName: "",
	displayName: "",
	department: "",
	jobTitle: "",
	managerName: "",
	managerUpn: "",
	office: "",
	employeeId: "",
	enabled: true,
});

export const emptyDevice = (externalId: string, hostName: string): DirectoryDevice => ({
	externalId,
	hostName,
	serial: "",
	os: "",
	osVersion: "",
	primaryUser: "",
	lastUser: "",
	lastSeen: null,
	compliance: "",
	health: "",
	riskLevel: "",
	riskScore: 0,
	openAlerts: 0,
	criticalVulns: 0,
	severeVulns: 0,
	apps: [],
});

export class IdentitySourceError extends Error {}
