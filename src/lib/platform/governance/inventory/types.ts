// The AI inventory's shapes. Kept free of server imports so the screens can
// use them too.

import type { AiSystemSummary } from "@/lib/platform/governance/ai-systems/types";

export const ASSET_TYPES = ["tool", "model", "vendor", "api_key", "agent", "mcp_server", "application"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/** What the approved AI list (#222) says about an asset. Derived, never stored. */
export const APPROVALS = ["approved", "not_approved", "not_covered"] as const;
export type Approval = (typeof APPROVALS)[number];

/**
 * A decision a person recorded that stands in for the derived approval until
 * it expires: kept under review, approved by exception, rejected, or retired.
 */
export const STATUS_OVERRIDES = ["under_review", "exception", "rejected", "retired"] as const;
export type StatusOverride = (typeof STATUS_OVERRIDES)[number];

/** What the register shows: the override when there is one, else the approval. */
export type AssetStatus = Approval | StatusOverride;
export const ASSET_STATUSES: AssetStatus[] = [...APPROVALS, ...STATUS_OVERRIDES];

/**
 * The status the register shows: a recorded decision until it expires, then
 * the approved list's answer again.
 */
export function effectiveStatus(record: HumanFields | null | undefined, approval: Approval, now: Date): { status: AssetStatus; decisionExpired: boolean } {
	const override = record?.statusOverride;
	if (!override) return { status: approval, decisionExpired: false };
	const expires = record.decisionExpiresAt ? Date.parse(record.decisionExpiresAt) : NaN;
	if (Number.isFinite(expires) && expires <= now.getTime()) return { status: approval, decisionExpired: true };
	return { status: override, decisionExpired: false };
}

export const RISK_RATINGS = ["low", "medium", "high"] as const;
export type RiskRating = (typeof RISK_RATINGS)[number];

/** Where a fact about an asset came from. */
export type EvidenceSource =
	/** A coding tool reported the response (shield360_collector_usage). */
	| "collector_usage"
	/** Time in an AI desktop application (shield360_collector_app_activity). */
	| "app_activity"
	/** Time on an AI website (shield360_collector_site_activity). */
	| "site_activity"
	/** A non-browser process talked to a provider (shield360_collector_network_observations). */
	| "network"
	/** An instrumented application or coding agent reported traces (shield360_agents_summary). */
	| "traces"
	/** Registered in the agent gateway, or calls it recorded. */
	| "gateway"
	/** A subscription entered under Costs → Subscriptions. */
	| "subscription"
	/** A spend connector billed for it. */
	| "connector"
	/** The vendor listed the key (shield360_vendor_keys). */
	| "vendor_keys"
	/** SHIELD: the Microsoft 365 Copilot connector: use by app and audited interactions (m365-copilot/read.ts). */
	| "m365_copilot"
	/** SHIELD: a collector found it installed or configured (shield360_collector_ai_software). */
	| "installed"
	/** SHIELD: a running process had AI inference loaded — on-device AI (shield360_collector_ai_runtimes). */
	| "on_device"
	/** SHIELD: code security — an app's latest `shield360 scan` lists AI components in its code or image (lib/security/code/governance.ts). */
	| "code";

export type EvidenceUnit = "responses" | "seconds" | "samples" | "requests" | "calls" | "seats" | "keys" | "tools" | "grants" | "amount" | "visits" | "interactions" | "people" | "installs" | "processes" | "components";

export type Evidence = {
	source: EvidenceSource;
	/** What the source calls it: the tool, service, process, subscription or connector. */
	name: string;
	count: number;
	unit: EvidenceUnit;
	first: string | null;
	last: string | null;
	/** A short, non-personal qualifier: a plan, a product, a key's masked hint. */
	detail?: string;
};

/** One use checked against the approved list, as #222 checks it. */
export type ApprovalCheck = { vendor: string; model: string };

export type OutsideUse = ApprovalCheck & { reason: "provider" | "model" };

export type AssetUsage = {
	responses: number;
	tokens: number;
	seconds: number;
	samples: number;
	requests: number;
	calls: number;
};

export type HumanFields = {
	owner: string;
	/**
	 * SHIELD: agent identity coverage — the member the owner is, when one was
	 * assigned (agent-authorization/coverage.ts); `owner` keeps their name.
	 * Absent or null for an owner typed as free text.
	 */
	ownerUserId?: string | null;
	businessOwner: string;
	purpose: string;
	useCase: string;
	riskRating: RiskRating | null;
	riskRationale: string;
	notes: string;
	reviewedAt: string | null;
	statusOverride: StatusOverride | null;
	decidedByUserId: string | null;
	decidedAt: string | null;
	conditions: string;
	decisionExpiresAt: string | null;
	detectedAt: string | null;
	updatedAt: string | null;
	updatedByUserId: string | null;
};

/**
 * SHIELD: AI software inventory — one machine and person an asset is
 * installed or configured for, as the latest snapshot reported it.
 */
export type AssetInstall = {
	kind: "app" | "runtime" | "ide_extension" | "mcp_server" | "installed_app";
	host: string;
	user: string;
	/** Bundle id, executable, extension id, runtime id or MCP server name. */
	identifier: string;
	version: string;
	/** The editor an extension is in, or the client an MCP server is configured in. */
	client: string;
	/** Apps: where it is installed, the home directory written as ~. */
	path?: string;
	/** MCP servers: the command's file name or the URL's host. Runtimes: the listen address. */
	target?: string;
	transport?: string;
	/** Runtimes: the models it serves locally, by name. */
	models?: string[];
	/** SHIELD: apps — the AI signatures found inside it ("npm:openai", "model:onnx"). */
	evidence?: string[];
	/** SHIELD: agent sandboxes — a runtime that runs them (NVIDIA OpenShell's gateway): how many were running. */
	sandboxes?: number;
	lastSeen: string;
};

/**
 * SHIELD: NAIC AI system register — what the asset's profile says, as the
 * inventory carries it (ai-systems/types.ts). Re-exported here so readers of
 * the inventory need not import the register.
 */
export type { AiSystemSummary };

export type InventoryAsset = {
	key: string;
	type: AssetType;
	name: string;
	vendor: string;
	/** False for a register entry not seen in the lookback period. */
	active: boolean;
	firstSeen: string | null;
	lastSeen: string | null;
	usage: AssetUsage;
	people: string[];
	machines: string[];
	/** People counted by a source that reports how many, not who. */
	reportedUsers: number;
	evidence: Evidence[];
	approval: Approval;
	/** Why the approval came out as it did. */
	approvalReason: "policy_off" | "nothing_to_check" | "inside" | "outside";
	outside: OutsideUse[];
	status: AssetStatus;
	/** A recorded status whose expiry has passed; the approved list decides again. */
	decisionExpired: boolean;
	record: HumanFields | null;
	/** Related findings from the other governance views. */
	findings: { keyIssues?: string[]; accessFindings?: number };
	/** Related assets by key: an agent's models, a key's vendor. */
	related: string[];
	/**
	 * SHIELD: inventory lifecycle — the material attributes the lifecycle
	 * compares (lifecycle/model.ts), each a sorted list of values. Absent for a
	 * register entry not seen in the lookback period.
	 */
	attributes?: Record<string, string[]>;
	/** SHIELD: AI software inventory — where it is installed. Absent when no collector reported it installed. */
	installs?: AssetInstall[];
	/**
	 * SHIELD: an AI tool, or an application with AI built in (Notion, Slack):
	 * collectors found it installed and it was classified so
	 * (collector/app-class.ts). Absent on assets from before it was worked out.
	 */
	aiClass?: "ai_tool" | "ai_built_in";
	/** SHIELD: where the AI class came from: admin when a reviewer in this environment set it, overriding the catalogue. */
	aiClassSource?: "admin" | "catalog" | "evidence" | "classifier";
	/** SHIELD: an installed app's identifiers (bundle IDs, executables), by which a reviewer may classify it. */
	appIdentifiers?: string[];
	/**
	 * SHIELD: NAIC AI system register — the asset's profile in brief: operation
	 * areas, model types, impact, production status and risk tier. Absent when
	 * nobody recorded a profile.
	 */
	aiSystem?: AiSystemSummary;
};

export type InventorySummary = {
	total: number;
	active: number;
	byType: Record<AssetType, number>;
	notApproved: number;
	unreviewed: number;
	highRisk: number;
	unowned: number;
	/** Rejected, and seen in the lookback period all the same. */
	rejectedInUse: number;
	/** A recorded status that has lapsed and wants a new decision. */
	decisionsExpired: number;
	/** SHIELD: NAIC AI system register — not retired, and tiered high (the override when there is one). Absent on reports from before it. */
	highRiskSystems?: number;
};

export type InventoryReport = {
	generatedAt: string;
	lookbackDays: number;
	policyEnabled: boolean;
	summary: InventorySummary;
	assets: InventoryAsset[];
	/** Sources that could not be read; the rest of the register is still shown. */
	unavailable: string[];
	/** Every vendor and owner in the register, for the filters, whatever is filtered. */
	vendors: string[];
	owners: string[];
};

export type InventoryFilters = {
	/** SHIELD: drill-down (C12) — never reviewed (and not retired), or a decision whose time ran out. */
	review?: "unreviewed" | "expired";
	type?: AssetType;
	status?: AssetStatus;
	risk?: RiskRating | "unrated";
	/** Text the owner contains, or "unassigned". */
	owner?: string;
	vendor?: string;
	q?: string;
	/** SHIELD: the risk score's band. Applied by the routes, which work the score out (risk/index.ts). */
	score?: "low" | "medium" | "high";
	/** SHIELD: inventory lifecycle — the asset's lifecycle state. Applied by the routes, which read the stored observations. */
	lifecycle?: "new" | "unchanged" | "changed" | "vanished" | "unknown" | "retired";
	/** SHIELD: AI software inventory — installed, seen in use, or installed and never seen in use. */
	presence?: "installed" | "in_use" | "installed_only";
	/** SHIELD: AI tools only, or applications with AI built in only. */
	aiClass?: "ai_tool" | "ai_built_in";
	/** SHIELD: NAIC AI system register — the risk tier reported (override, else inherent), or untiered. */
	tier?: "high" | "moderate" | "low" | "untiered";
};
