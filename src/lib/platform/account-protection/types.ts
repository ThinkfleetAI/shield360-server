export type AnomalyType =
	| "new_ip"
	| "new_country"
	| "new_device"
	| "unusual_time"
	| "impossible_travel"
	| "brute_force"
	| "lockout_storm"
	| "velocity_spike"
	| "service_account_deviation";

export type AnomalySeverity = "low" | "medium" | "high" | "critical";

export type AnomalyStatus = "open" | "acknowledged" | "false_positive" | "resolved";

export type BaselineStatus = "learning" | "active" | "stale";

export type SignInOutcome = "success" | "failure" | "lockout" | "mfa_required";

export type SignInSource = "entra_id" | "okta" | "google_workspace" | "local";

export type SignInEvent = {
	databaseConfigId: string;
	connectorId: string;
	source: SignInSource;
	eventId: string;
	timestamp: Date;
	upn: string;
	email: string;
	displayName: string;
	outcome: SignInOutcome;
	failureReason: string;
	ipAddress: string;
	country: string;
	city: string;
	latitude: number;
	longitude: number;
	userAgent: string;
	deviceId: string;
	deviceName: string;
	os: string;
	browser: string;
	clientApp: string;
	isInteractive: boolean;
	mfaSatisfied: boolean;
	riskLevel: string;
	riskDetail: string;
	conditionalAccessStatus: string;
	isServiceAccount: boolean;
};

export type AccountBaseline = {
	databaseConfigId: string;
	upn: string;
	isServiceAccount: boolean;
	learningStarted: Date;
	learningEnded: Date | null;
	observationCount: number;
	knownIps: string[];
	knownCountries: string[];
	knownCities: string[];
	knownDevices: string[];
	knownUserAgents: string[];
	knownClientApps: string[];
	hourHistogram: number[];
	weekdayHistogram: number[];
	avgLoginsPerDay: number;
	maxLoginsPerDay: number;
	avgFailedPerDay: number;
	maxFailedPerDay: number;
	status: BaselineStatus;
	updatedAt: Date;
};

export type AccountAnomaly = {
	databaseConfigId: string;
	anomalyId: string;
	detectedAt: Date;
	upn: string;
	isServiceAccount: boolean;
	anomalyType: AnomalyType;
	severity: AnomalySeverity;
	signInEventId: string;
	ipAddress: string;
	country: string;
	city: string;
	deviceId: string;
	previousIp: string;
	previousCountry: string;
	previousCity: string;
	distanceKm: number;
	timeBetweenSeconds: number;
	failedCount: number;
	windowMinutes: number;
	description: string;
	baselineSnapshot: string;
	status: AnomalyStatus;
	resolvedBy: string;
	resolvedAt: Date | null;
	resolutionNote: string;
};

export type AccountProtectionConfig = {
	learningDays: number;
	serviceAccountLearningDays: number;
	impossibleTravelSpeedKph: number;
	bruteForceThreshold: number;
	bruteForceWindowMinutes: number;
	serviceAccounts: string[];
	enabled: boolean;
};

export const DEFAULT_CONFIG: AccountProtectionConfig = {
	learningDays: 14,
	serviceAccountLearningDays: 7,
	impossibleTravelSpeedKph: 900,
	bruteForceThreshold: 10,
	bruteForceWindowMinutes: 15,
	serviceAccounts: [],
	enabled: true,
};
