export type EmailThreatType =
	| "phishing"
	| "bec"
	| "social_engineering"
	| "credential_harvest"
	| "impersonation"
	| "spoofing";

export type EmailThreatSeverity = "low" | "medium" | "high" | "critical";

export type EmailThreatStatus = "open" | "acknowledged" | "false_positive" | "resolved" | "quarantined";

export type AuthResult = "pass" | "fail" | "softfail" | "neutral" | "none" | "temperror" | "permerror";

export type EmailThreat = {
	databaseConfigId: string;
	connectorId: string;
	threatId: string;
	detectedAt: Date;
	messageId: string;
	internetMessageId: string;
	senderAddress: string;
	senderDisplayName: string;
	recipientAddress: string;
	subjectHash: string;
	threatType: EmailThreatType;
	severity: EmailThreatSeverity;
	confidence: number;
	signals: EmailSignal[];
	senderDomain: string;
	spfResult: AuthResult;
	dkimResult: AuthResult;
	dmarcResult: AuthResult;
	replyToMismatch: boolean;
	linkCount: number;
	suspiciousLinkCount: number;
	hasAttachment: boolean;
	status: EmailThreatStatus;
};

export type EmailSignal = {
	name: string;
	weight: number;
	detail: string;
};

export type EmailScanConfig = {
	enabled: boolean;
	scanInbound: boolean;
	scanInternal: boolean;
	maxMessagesPerRun: number;
	phishingThreshold: number;
	becThreshold: number;
};

export const DEFAULT_SCAN_CONFIG: EmailScanConfig = {
	enabled: true,
	scanInbound: true,
	scanInternal: false,
	maxMessagesPerRun: 500,
	phishingThreshold: 0.6,
	becThreshold: 0.7,
};
