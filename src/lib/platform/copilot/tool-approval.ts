import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { vendorForService } from "@/lib/platform/collector/ai-catalog";
import { AI_GUARD_KINDS, AI_TOOLS_DEFAULT, type AiGuardAction, type AiGuardKind, type AiToolAction } from "@/lib/platform/collector/ai-guard";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";

// SHIELD: Copilot integration — "Is this AI tool approved for <data type>?"
//
// Everything Shield360 already knows about a tool, read for one environment
// and weighed in one place (decideToolApproval, pure):
//
//   the AI tools policy      allow / warn / block for the tool's vendor
//   the inventory register   a recorded exception, rejection or retirement
//   AI requests (intake)     an approval (with its data types, conditions
//                            and expiry) or a rejection
//   the AI analyst catalog   a destination approved or rejected
//   the approved list        whether the vendor is an approved provider
//   the sensitive-data rule  what happens to this data type in any AI tool
//
// A refusal anywhere wins; then a data-type restriction; then an approval.
// Nothing recorded at all is "unknown", with the way to ask.

export const DATA_TYPES = [...AI_GUARD_KINDS, "none"] as const;
export type DataType = (typeof DATA_TYPES)[number];
export const isDataType = (v: unknown): v is DataType => typeof v === "string" && (DATA_TYPES as readonly string[]).includes(v);

export type Verdict = "approved" | "approved_with_conditions" | "not_for_this_data" | "not_approved" | "unknown";

export type Reason = { source: "ai_tools_policy" | "inventory" | "ai_request" | "analyst_catalog" | "approved_list" | "data_policy"; detail: string };

export type ApprovalSignals = {
	tool: string;
	vendor: string;
	dataType: DataType | null;
	toolAction: AiToolAction | null;
	inventory: { status: string | null; conditions: string; expiresAt: Date | null } | null;
	intake: { status: string; dataCategories: string[]; conditions: string; expiresAt: Date | null; rejectionReason: string } | null;
	catalog: { status: string } | null;
	approvedList: { enabled: boolean; vendorApproved: boolean };
	dataAction: AiGuardAction | null;
};

export type ToolApprovalAnswer = {
	tool: string;
	vendor: string;
	dataType: DataType | null;
	verdict: Verdict;
	summary: string;
	reasons: Reason[];
	conditions: string;
	expiresAt: string | null;
	nextStep: string;
};

const live = (expiresAt: Date | null, now: Date) => !expiresAt || expiresAt > now;

export function decideToolApproval(s: ApprovalSignals, now = new Date()): ToolApprovalAnswer {
	const m = getMessage();
	const reasons: Reason[] = [];
	let refused = false;
	let approved = false;
	let conditions = "";
	let expiresAt: Date | null = null;
	let dataRestricted = false;

	if (s.toolAction === "block") {
		refused = true;
		reasons.push({ source: "ai_tools_policy", detail: m.COPILOT_REASON_TOOL_BLOCKED });
	} else if (s.toolAction === "warn") reasons.push({ source: "ai_tools_policy", detail: m.COPILOT_REASON_TOOL_WARN });
	else if (s.toolAction === "allow") reasons.push({ source: "ai_tools_policy", detail: m.COPILOT_REASON_TOOL_ALLOWED });

	const inv = s.inventory;
	if (inv?.status === "rejected" || inv?.status === "retired") {
		refused = true;
		reasons.push({ source: "inventory", detail: m.COPILOT_REASON_INVENTORY_REFUSED(inv.status) });
	} else if (inv?.status === "exception" && live(inv.expiresAt, now)) {
		approved = true;
		conditions = inv.conditions;
		expiresAt = inv.expiresAt;
		reasons.push({ source: "inventory", detail: m.COPILOT_REASON_INVENTORY_EXCEPTION });
	} else if (inv?.status === "under_review") {
		reasons.push({ source: "inventory", detail: m.COPILOT_REASON_INVENTORY_REVIEW });
	}

	const intake = s.intake;
	if (intake?.status === "rejected") {
		refused = true;
		reasons.push({ source: "ai_request", detail: m.COPILOT_REASON_REQUEST_REJECTED(intake.rejectionReason) });
	} else if (intake?.status === "approved" && live(intake.expiresAt, now)) {
		approved = true;
		conditions = conditions || intake.conditions;
		expiresAt = expiresAt || intake.expiresAt;
		reasons.push({ source: "ai_request", detail: m.COPILOT_REASON_REQUEST_APPROVED(intake.dataCategories.join(", ")) });
		// An approval names the data it covers; other sensitive data is not covered.
		if (s.dataType && s.dataType !== "none" && !intake.dataCategories.includes(s.dataType)) dataRestricted = true;
	} else if (intake && ["submitted", "in_review", "more_info"].includes(intake.status)) {
		reasons.push({ source: "ai_request", detail: m.COPILOT_REASON_REQUEST_OPEN });
	}

	if (s.catalog?.status === "rejected") {
		refused = true;
		reasons.push({ source: "analyst_catalog", detail: m.COPILOT_REASON_CATALOG_REJECTED });
	} else if (s.catalog?.status === "approved") {
		approved = true;
		reasons.push({ source: "analyst_catalog", detail: m.COPILOT_REASON_CATALOG_APPROVED });
	}

	if (s.approvedList.enabled) {
		if (s.approvedList.vendorApproved) {
			approved = true;
			reasons.push({ source: "approved_list", detail: m.COPILOT_REASON_LIST_APPROVED(s.vendor) });
		} else {
			reasons.push({ source: "approved_list", detail: m.COPILOT_REASON_LIST_MISSING(s.vendor) });
		}
	}

	if (s.dataType && s.dataType !== "none") {
		if (s.dataAction === "block") {
			dataRestricted = true;
			reasons.push({ source: "data_policy", detail: m.COPILOT_REASON_DATA_BLOCKED(s.dataType) });
		} else if (s.dataAction === "mask") {
			reasons.push({ source: "data_policy", detail: m.COPILOT_REASON_DATA_MASKED(s.dataType) });
		} else if (s.dataAction === "warn") {
			reasons.push({ source: "data_policy", detail: m.COPILOT_REASON_DATA_WARN(s.dataType) });
		}
	}

	let verdict: Verdict;
	if (refused) verdict = "not_approved";
	else if (dataRestricted) verdict = "not_for_this_data";
	else if (approved && (conditions || s.toolAction === "warn")) verdict = "approved_with_conditions";
	else if (approved || s.toolAction === "allow") verdict = "approved";
	else verdict = "unknown";

	return {
		tool: s.tool,
		vendor: s.vendor,
		dataType: s.dataType,
		verdict,
		summary: m.COPILOT_VERDICT(verdict, s.tool, s.dataType && s.dataType !== "none" ? s.dataType : null),
		reasons,
		conditions,
		expiresAt: expiresAt ? expiresAt.toISOString() : null,
		nextStep: verdict === "approved" ? "" : m.COPILOT_NEXT_STEP(verdict),
	};
}

const slug = (value: string) =>
	value
		.toLowerCase()
		.replace(/[^a-z0-9.]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 80);

/** Reads every signal for one tool in one environment. */
export async function toolApproval(tenantId: string, tool: string, dataType: DataType | null, now = new Date()): Promise<ToolApprovalAnswer> {
	const vendor = vendorForService(tool);
	const [policy, approvedModels, inventory, intake, catalog] = await Promise.all([
		getCollectorPolicy(tenantId).catch(() => null),
		getApprovedModelsPolicy(tenantId).catch(() => null),
		prisma.aiInventoryRecord.findFirst({
			where: { databaseConfigId: tenantId, assetKey: { in: [`tool:${slug(tool)}`, `vendor:${vendor}`, `application:${slug(tool)}`] }, statusOverride: { not: null } },
			orderBy: { updatedAt: "desc" },
		}),
		prisma.aiIntakeRequest.findFirst({
			where: { databaseConfigId: tenantId, name: { equals: tool, mode: "insensitive" }, status: { not: "withdrawn" } },
			orderBy: { updatedAt: "desc" },
		}),
		prisma.analystCatalogEntry.findFirst({
			where: { databaseConfigId: tenantId, name: { equals: tool.toLowerCase().replace(/^www\./, ""), mode: "insensitive" }, status: { in: ["approved", "rejected"] } },
		}),
	]);
	const aiTools = (policy?.aiTools || {}) as Record<string, AiToolAction>;
	const kinds = (policy?.aiGuardKinds || {}) as Partial<Record<AiGuardKind, AiGuardAction>>;
	const dataAction = dataType && dataType !== "none" ? kinds[dataType] ?? (policy?.aiGuard as AiGuardAction | undefined) ?? null : null;
	return decideToolApproval(
		{
			tool,
			vendor,
			dataType,
			toolAction: aiTools[vendor] ?? aiTools[AI_TOOLS_DEFAULT] ?? null,
			inventory: inventory ? { status: inventory.statusOverride, conditions: inventory.conditions, expiresAt: inventory.decisionExpiresAt } : null,
			intake: intake
				? { status: intake.status, dataCategories: intake.dataCategories, conditions: intake.conditions, expiresAt: intake.decisionExpiresAt, rejectionReason: intake.rejectionReason }
				: null,
			catalog: catalog ? { status: catalog.status } : null,
			approvedList: { enabled: !!approvedModels?.enabled, vendorApproved: !!approvedModels?.enabled && approvedModels.providers.includes(vendor) },
			dataAction,
		},
		now
	);
}
