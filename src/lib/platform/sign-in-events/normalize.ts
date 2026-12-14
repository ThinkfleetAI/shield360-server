import type { SignInEvent, SignInSource } from "@/lib/platform/account-protection/types";

type EntraSignIn = {
	id: string;
	createdDateTime: string;
	userPrincipalName?: string;
	userDisplayName?: string;
	userId?: string;
	appDisplayName?: string;
	ipAddress?: string;
	clientAppUsed?: string;
	status?: { errorCode?: number; failureReason?: string };
	location?: {
		city?: string;
		state?: string;
		countryOrRegion?: string;
		geoCoordinates?: { latitude?: number; longitude?: number };
	};
	deviceDetail?: {
		deviceId?: string;
		displayName?: string;
		operatingSystem?: string;
		browser?: string;
	};
	isInteractive?: boolean;
	mfaDetail?: { authDetail?: string };
	riskLevelDuringSignIn?: string;
	riskDetail?: string;
	conditionalAccessStatus?: string;
	appliedConditionalAccessPolicies?: unknown[];
	servicePrincipalId?: string;
};

function parseOutcome(status?: { errorCode?: number }): "success" | "failure" | "lockout" {
	if (!status || status.errorCode === 0) return "success";
	if (status.errorCode === 50053 || status.errorCode === 50057) return "lockout";
	return "failure";
}

export function normalizeEntraSignIn(
	raw: EntraSignIn,
	databaseConfigId: string,
	connectorId: string,
	serviceAccountUpns: Set<string>,
): SignInEvent {
	const upn = (raw.userPrincipalName || "").toLowerCase();
	return {
		databaseConfigId,
		connectorId,
		source: "entra_id" as SignInSource,
		eventId: raw.id,
		timestamp: new Date(raw.createdDateTime),
		upn,
		email: upn,
		displayName: raw.userDisplayName || "",
		outcome: parseOutcome(raw.status),
		failureReason: raw.status?.failureReason || "",
		ipAddress: raw.ipAddress || "",
		country: raw.location?.countryOrRegion || "",
		city: raw.location?.city || "",
		latitude: raw.location?.geoCoordinates?.latitude || 0,
		longitude: raw.location?.geoCoordinates?.longitude || 0,
		userAgent: "",
		deviceId: raw.deviceDetail?.deviceId || "",
		deviceName: raw.deviceDetail?.displayName || "",
		os: raw.deviceDetail?.operatingSystem || "",
		browser: raw.deviceDetail?.browser || "",
		clientApp: raw.clientAppUsed || raw.appDisplayName || "",
		isInteractive: raw.isInteractive !== false,
		mfaSatisfied: raw.mfaDetail?.authDetail === "MFA completed",
		riskLevel: raw.riskLevelDuringSignIn || "",
		riskDetail: raw.riskDetail || "",
		conditionalAccessStatus: raw.conditionalAccessStatus || "",
		isServiceAccount: !!raw.servicePrincipalId || serviceAccountUpns.has(upn),
	};
}

export function normalizeLocalAuthEvent(
	auditEvent: {
		id: string;
		createdAt: Date;
		actorEmail: string | null;
		actorId: string | null;
		outcome: string;
		ip: string | null;
		userAgent: string | null;
		metadata: Record<string, unknown>;
	},
	databaseConfigId: string,
): SignInEvent {
	const email = (auditEvent.actorEmail || "").toLowerCase();
	const reason = String(auditEvent.metadata?.reason || "");
	return {
		databaseConfigId,
		connectorId: "local",
		source: "local" as SignInSource,
		eventId: auditEvent.id,
		timestamp: auditEvent.createdAt,
		upn: email,
		email,
		displayName: "",
		outcome: auditEvent.outcome === "success" ? "success" : "failure",
		failureReason: reason,
		ipAddress: auditEvent.ip || "",
		country: "",
		city: "",
		latitude: 0,
		longitude: 0,
		userAgent: auditEvent.userAgent || "",
		deviceId: "",
		deviceName: "",
		os: "",
		browser: "",
		clientApp: "shield360",
		isInteractive: true,
		mfaSatisfied: false,
		riskLevel: "",
		riskDetail: "",
		conditionalAccessStatus: "",
		isServiceAccount: false,
	};
}
