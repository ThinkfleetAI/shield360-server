// SHIELD: code security — the shapes the Code page and its read APIs share.
// Kept free of server imports so the screens can use them too.

export const CODE_FINDING_KINDS = ["vulnerability", "misconfiguration", "secret", "code"] as const;
export type CodeFindingKindView = (typeof CODE_FINDING_KINDS)[number];

export const CODE_SEVERITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "UNKNOWN"] as const;
export type CodeSeverityView = (typeof CODE_SEVERITY_ORDER)[number];

export const CODE_FINDING_STATUSES = ["open", "fixed", "accepted_risk"] as const;
export type CodeFindingStatusValue = (typeof CODE_FINDING_STATUSES)[number];
export const isCodeFindingStatus = (v: unknown): v is CodeFindingStatusValue => typeof v === "string" && (CODE_FINDING_STATUSES as readonly string[]).includes(v);

/** 32 hex, as lib/security/code/scan-input.ts writes it. */
export const CODE_FINDING_FINGERPRINT = /^[0-9a-f]{32}$/;
export const CODE_FINDING_NOTE_MAX = 500;

/** Exposure-weighted priority, highest first (exposure.ts). */
export const CODE_PRIORITIES = ["P1", "P2", "P3", "P4"] as const;
export type CodePriority = (typeof CODE_PRIORITIES)[number];

/** What Shield360 saw of an app at run time; each is null when it could not be read. */
export type AppExposure = {
	/** Spans with service.name = the app in the last 7 days. */
	live: boolean | null;
	/** Attacks runtime protection reported for the app in the last 7 days. */
	attacks: number | null;
	/** Vulnerabilities runtime protection (passive IAST) reported for the app in the last 30 days. */
	raspVulnerabilities: number | null;
	/** An Edge instance that checked in during the last 24 hours routes the app. */
	behindEdge: boolean | null;
};

export type CodePriorityFactor = "live" | "attacked" | "rasp_vulnerable" | "behind_edge" | "ai_component" | "fix_available";

export type CodeFindingPriority = {
	priority: CodePriority;
	/** 0–100: the severity's base, plus or minus each factor (exposure.ts). */
	score: number;
	/** The factors that moved the score, in the order they apply. */
	factors: CodePriorityFactor[];
};

export type CodeFindingView = {
	fingerprint: string;
	kind: CodeFindingKindView;
	app: string;
	targetType: string;
	targetName: string;
	ruleId: string;
	aliases: string[];
	title: string;
	severity: CodeSeverityView;
	cvss: number | null;
	cwe: string[];
	packageName: string | null;
	packageVersion: string | null;
	fixedVersion: string | null;
	ecosystem: string | null;
	purl: string | null;
	file: string;
	line: number | null;
	resolution: string | null;
	aiComponent: boolean;
	publishedAt: string | null;
	firstSeen: string | null;
	scanId: string;
	scannedAt: string;
	status: CodeFindingStatusValue;
	note: string;
	statusUpdatedAt: string | null;
	priority: CodeFindingPriority;
};

export type CodeFindingList = {
	findings: CodeFindingView[];
	/** More findings matched than were returned (CODE_FINDING_LIMIT). */
	truncated: boolean;
	apps: string[];
	targetTypes: string[];
	exposure: Record<string, AppExposure>;
	/** Exposure signals that could not be read; the priority is worked out without them. */
	exposureUnavailable: string[];
	canManage: boolean;
	scans: number;
};

export type CodeFindingDetail = {
	finding: CodeFindingView;
	/** Other apps of the environment whose latest scans report the same rule in the same package (or file, for checks). */
	alsoIn: { app: string; targetType: string; targetName: string; fingerprint: string; packageVersion: string | null }[];
	exposure: AppExposure;
	canManage: boolean;
};

export type CodeScanSummary = {
	id: string;
	app: string;
	targetType: string;
	targetName: string;
	commit: string | null;
	branch: string | null;
	scanner: string;
	scannerVersion: string;
	truncated: boolean;
	counts: { critical: number; high: number; medium: number; low: number; unknown: number; misconfigurations: number; secrets: number; codeFindings: number; components: number; aiComponents: number };
	createdAt: string;
	/** Whether this is the target's latest scan, the one whose findings are kept. */
	latest: boolean;
};

/** `latestScanId` is the scan whose findings and components are kept. */
export type CodeTarget = {
	app: string;
	targetType: string;
	targetName: string;
	scans: number;
	lastScanAt: string;
	latestScanId: string | null;
	/** SHIELD: where a running image runs (its latest cluster scan), or null. */
	runtime?: { cluster: string; workloads: { namespace: string; kind: string; name: string; pods: number }[]; pods: number; nodes: number; seenAt: string } | null;
};

/** canManage: the caller may remove targets (ai_security.manage); absent from older answers. */
export type CodeScanHistory = { targets: CodeTarget[]; scans: CodeScanSummary[]; scan: CodeScanSummary | null; canManage?: boolean };

export type CodeComponentView = {
	app: string;
	targetType: string;
	targetName: string;
	name: string;
	version: string;
	ecosystem: string;
	purl: string | null;
	direct: boolean;
	file: string | null;
	aiComponent: boolean;
	scanId: string;
};

export type CodeComponentList = { components: CodeComponentView[]; truncated: boolean; apps: string[]; aiComponents: number };
