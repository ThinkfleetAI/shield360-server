import prisma from "@/lib/prisma";
import type { ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import type { AssetStatus, AssetType, InventoryAsset } from "@/lib/platform/governance/inventory/types";

// SHIELD: Shield360 for Microsoft 365 — which AI tools are approved.
//
// From the AI inventory (each asset's status, with the conditions and use
// case a reviewer recorded) and the approved AI requests (the kinds of data
// each approval covered). The add-in compares that with the kinds of
// sensitive data it found in the open document, on the person's machine, to
// say which tools fit this document. No usage, people or machines are sent.

const TYPES: readonly AssetType[] = ["tool", "model", "application", "agent", "vendor"];
const MAX_TOOLS = 300;
const ORDER: Record<string, number> = { approved: 0, exception: 1, under_review: 2, not_covered: 3, not_approved: 4, rejected: 5 };

export type ToolStatus = {
	key: string;
	type: AssetType;
	name: string;
	vendor: string;
	status: AssetStatus;
	conditions: string;
	useCase: string;
	decisionExpiresAt: string | null;
	/** Kinds of sensitive data an approved AI request for it covered; null when no request recorded any. */
	approvedDataCategories: string[] | null;
	link: string;
};

export type AddinStatus = {
	policy: { enabled: boolean; providers: string[]; models: string[] };
	tools: ToolStatus[];
	links: { inventory: string; requests: string };
};

export type ApprovedIntake = { assetKey: string | null; dataCategories: string[]; decisionExpiresAt: Date | null };

/** Pure: the status the add-in shows, from the inventory, the policy and the approved requests. */
export function buildStatus(assets: InventoryAsset[], policy: ApprovedModelsPolicy, approvals: ApprovedIntake[], now = new Date()): AddinStatus {
	const covered = new Map<string, Set<string>>();
	for (const a of approvals) {
		if (!a.assetKey) continue;
		if (a.decisionExpiresAt && a.decisionExpiresAt.getTime() <= now.getTime()) continue;
		const set = covered.get(a.assetKey) ?? new Set<string>();
		for (const kind of a.dataCategories) set.add(kind);
		covered.set(a.assetKey, set);
	}
	const tools = assets
		.filter((a) => TYPES.includes(a.type) && a.status !== "retired")
		.map(
			(a): ToolStatus => ({
				key: a.key,
				type: a.type,
				name: a.name,
				vendor: a.vendor,
				status: a.status,
				conditions: a.record?.conditions || "",
				useCase: a.record?.useCase || a.record?.purpose || "",
				decisionExpiresAt: a.record?.decisionExpiresAt ?? null,
				approvedDataCategories: covered.has(a.key) ? Array.from(covered.get(a.key)!).sort() : null,
				link: `/compliance/ai-inventory/asset?key=${encodeURIComponent(a.key)}`,
			})
		)
		.sort((x, y) => (ORDER[x.status] ?? 9) - (ORDER[y.status] ?? 9) || x.name.localeCompare(y.name))
		.slice(0, MAX_TOOLS);
	return {
		policy: { enabled: policy.enabled, providers: policy.providers, models: policy.models },
		tools,
		links: { inventory: "/compliance/ai-inventory", requests: "/compliance/ai-requests" },
	};
}

export async function loadStatus(tenantId: string): Promise<AddinStatus> {
	const [{ getInventory }, { getApprovedModelsPolicy }] = await Promise.all([
		import("@/lib/platform/governance/inventory"),
		import("@/lib/platform/governance/approved-models-policy"),
	]);
	const [report, policy, approvals] = await Promise.all([
		getInventory(tenantId),
		getApprovedModelsPolicy(tenantId),
		prisma.aiIntakeRequest.findMany({
			where: { databaseConfigId: tenantId, status: "approved", assetKey: { not: null } },
			select: { assetKey: true, dataCategories: true, decisionExpiresAt: true },
			take: 2000,
		}),
	]);
	return buildStatus(report.assets, policy, approvals);
}
