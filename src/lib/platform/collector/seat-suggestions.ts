import prisma from "@/lib/prisma";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { catalogPlan, catalogPlanFor, catalogVendor, planDefaults } from "@/lib/platform/collector/subscription-catalog";
import { subscriptionFor, subscriptionsMatching } from "@/lib/platform/collector/subscription-match";
import type { TenantSubscription } from "@/lib/platform/collector/cost";

// SHIELD: "Add this subscription" — a paid plan a collector reports a person
// signed in to (Claude Pro or Max, ChatGPT Plus or Pro, Cursor Pro…) with no
// seat on file. Instead of only calling the usage "untracked", the plan,
// tier, list price and person are known, so the subscription is suggested
// pre-filled and created with one click.
//
// Only what the tool states is used. A Claude Max account whose rate-limit
// tier does not say 5x or 20x is offered both, not guessed.

export type SeatSuggestion = {
	/** Stable id: person, tool and catalog plan. */
	id: string;
	userName: string;
	tool: string;
	vendor: string;
	/** The plan as the tool reported it, and its tier. */
	reportedPlan: string;
	tier: string;
	/** Catalog plans this could be: one when the tool says which, more when it does not. */
	choices: { planKey: string; name: string; seatCostMonthly: number | null }[];
	/** "add": no such subscription on file. "seat": one is, and this person holds no seat on it. */
	action: "add" | "seat";
	subscriptionId: string | null;
	subscriptionName: string;
	lastSeenAt: string;
};

export type SuggestionIdentity = { userName: string; tool: string; authMode: string; planTier: string; rateLimitTier: string; lastSeenAt: Date };

/** The catalog plans a reported plan and tier can be, by tool; [] when it is not a paid personal seat. */
export function catalogChoices(tool: string, plan: string, tier: string): { vendor: string; planKeys: string[]; usagePlan: string } | null {
	const p = plan.toLowerCase();
	const t = tier.toLowerCase();
	if (tool === "claude-code") {
		if (p === "claude_pro") return { vendor: "anthropic", planKeys: ["claude-pro"], usagePlan: p };
		if (p === "claude_max") {
			if (/20x/.test(t)) return { vendor: "anthropic", planKeys: ["claude-max-20x"], usagePlan: p };
			if (/5x/.test(t)) return { vendor: "anthropic", planKeys: ["claude-max-5x"], usagePlan: p };
			return { vendor: "anthropic", planKeys: ["claude-max-5x", "claude-max-20x"], usagePlan: p };
		}
		return null;
	}
	if (tool === "codex") {
		const key = { plus: "chatgpt-plus", pro: "chatgpt-pro", team: "chatgpt-business", business: "chatgpt-business" }[p];
		return key ? { vendor: "openai", planKeys: [key], usagePlan: "chatgpt" } : null;
	}
	if (tool === "cursor") {
		const key = { pro: "cursor-pro", pro_plus: "cursor-pro-plus", "pro+": "cursor-pro-plus", ultra: "cursor-ultra", team: "cursor-teams", business: "cursor-teams" }[p];
		return key ? { vendor: "cursor", planKeys: [key], usagePlan: "cursor" } : null;
	}
	return null;
}

/** Pure: suggestions for every paid personal plan with no seat on file. */
export function seatSuggestions(identities: SuggestionIdentity[], subscriptions: TenantSubscription[]): SeatSuggestion[] {
	const out = new Map<string, SeatSuggestion>();
	for (const i of identities) {
		if (i.authMode !== "account" || !i.userName) continue;
		const mapped = catalogChoices(i.tool, i.planTier, i.rateLimitTier);
		if (!mapped) continue;
		const row = { user_name: i.userName, tool: i.tool, plan: mapped.usagePlan };
		if (subscriptionFor(row, subscriptions)) continue;
		const choices = mapped.planKeys
			.map((key) => catalogPlan(mapped.vendor, key))
			.filter((plan): plan is NonNullable<typeof plan> => Boolean(plan))
			.map((plan) => ({ planKey: plan.key, name: plan.name, seatCostMonthly: plan.seatCostMonthly }));
		if (!choices.length) continue;
		// A subscription for this exact plan already on file gets a seat rather than a twin.
		const existing =
			choices.length === 1 ? (subscriptionsMatching(row, subscriptions).find((s) => catalogPlanFor(mapped.vendor, s.plan)?.key === choices[0].planKey) ?? null) : null;
		const id = `${i.userName.toLowerCase()}|${i.tool}|${choices.map((c) => c.planKey).join("+")}`;
		const prior = out.get(id);
		if (prior && prior.lastSeenAt >= i.lastSeenAt.toISOString()) continue;
		out.set(id, {
			id,
			userName: i.userName,
			tool: i.tool,
			vendor: mapped.vendor,
			reportedPlan: i.planTier,
			tier: i.rateLimitTier,
			choices,
			action: existing ? "seat" : "add",
			subscriptionId: existing?.id ?? null,
			subscriptionName: existing?.name ?? "",
			lastSeenAt: i.lastSeenAt.toISOString(),
		});
	}
	return Array.from(out.values()).sort((a, b) => a.userName.localeCompare(b.userName) || a.tool.localeCompare(b.tool));
}

const RECENT_DAYS = 45;

export async function loadSeatSuggestions(tenantId: string, subscriptions: TenantSubscription[], now = new Date()): Promise<SeatSuggestion[]> {
	if (!isValidTenantId(tenantId)) return [];
	const identities = await prisma.aiAccountIdentity.findMany({
		where: {
			databaseConfigId: tenantId,
			authMode: "account",
			tool: { in: ["claude-code", "codex", "cursor"] },
			lastSeenAt: { gte: new Date(now.getTime() - RECENT_DAYS * 86_400_000) },
		},
		select: { userName: true, tool: true, authMode: true, planTier: true, rateLimitTier: true, lastSeenAt: true },
		take: 5_000,
	});
	return seatSuggestions(identities, subscriptions);
}

export type AcceptInput = { userName?: unknown; tool?: unknown; planKey?: unknown };

/** Validates an accept request; the first problem a person should fix, or the fields. */
export function parseAccept(input: AcceptInput): { userName: string; tool: string; planKey: string } | { error: string } {
	const userName = typeof input?.userName === "string" ? input.userName.trim() : "";
	const tool = typeof input?.tool === "string" ? input.tool.trim() : "";
	const planKey = typeof input?.planKey === "string" ? input.planKey.trim() : "";
	if (!/^[A-Za-z0-9._@\\ -]{1,120}$/.test(userName)) return { error: "The person must be a user name as the collector reports it." };
	if (!["claude-code", "codex", "cursor"].includes(tool)) return { error: "Unknown tool." };
	if (!/^[a-z0-9-]{1,60}$/.test(planKey)) return { error: "Unknown plan." };
	return { userName, tool, planKey };
}

/**
 * Accepts a suggestion: adds the person's seat to the subscription on file
 * for that plan, or creates the subscription from the catalog (list price,
 * the collector's spelling of tools and plans) with their seat. Only a
 * suggestion that stands for this tenant now can be accepted. Returns null
 * when it does not.
 */
export async function acceptSeatSuggestion(
	tenantId: string,
	input: { userName: string; tool: string; planKey: string },
	subscriptions: TenantSubscription[],
	userId?: string,
	now = new Date()
): Promise<{ subscriptionId: string; created: boolean } | null> {
	const suggestion = (await loadSeatSuggestions(tenantId, subscriptions, now)).find(
		(s) => s.userName.toLowerCase() === input.userName.toLowerCase() && s.tool === input.tool && s.choices.some((c) => c.planKey === input.planKey)
	);
	if (!suggestion) return null;
	const defaults = planDefaults(suggestion.vendor, input.planKey);
	if (!defaults || !catalogVendor(suggestion.vendor)) return null;
	return prisma.$transaction(async (tx) => {
		let subscriptionId = suggestion.action === "seat" ? suggestion.subscriptionId : null;
		let created = false;
		if (!subscriptionId) {
			const sameName = await tx.subscription.findFirst({ where: { databaseConfigId: tenantId, vendor: suggestion.vendor, plan: defaults.plan }, select: { id: true } });
			subscriptionId = sameName?.id ?? null;
		}
		if (!subscriptionId) {
			const row = await tx.subscription.create({
				data: {
					databaseConfigId: tenantId,
					name: defaults.name,
					vendor: suggestion.vendor,
					plan: defaults.plan,
					seatCostMonthly: Number(defaults.seatCostMonthly) || 0,
					currency: "USD",
					seatsPurchased: 0,
					matchTools: defaults.matchTools,
					matchPlans: defaults.matchPlans,
					notes: "Added from a plan the collector reported.",
					createdByUserId: userId,
				},
				select: { id: true },
			});
			subscriptionId = row.id;
			created = true;
		}
		await tx.subscriptionSeat.upsert({
			where: { subscriptionId_userName: { subscriptionId, userName: suggestion.userName } },
			create: { subscriptionId, userName: suggestion.userName, assignedByUserId: userId, assignedAt: now },
			update: { releasedAt: null, assignedByUserId: userId },
		});
		// Seats bought cover seats held.
		const held = await tx.subscriptionSeat.count({ where: { subscriptionId, releasedAt: null } });
		await tx.subscription.updateMany({ where: { id: subscriptionId, databaseConfigId: tenantId, seatsPurchased: { lt: held } }, data: { seatsPurchased: held } });
		return { subscriptionId, created };
	});
}
