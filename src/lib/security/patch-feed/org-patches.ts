import prisma from "@/lib/prisma";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { getEdgeRulePacks, getSdkPatchRules } from "./effective";
import { deliverablePatches, MAX_APPROVED_PER_ENVIRONMENT, sdkRulesForApp, type EnvironmentPatch } from "./org-draft";
import type { SdkPatchRule } from "./types";

// SHIELD: virtual patching — the environment's own patches: drafts approved
// on the Known CVEs screen (draft-store.ts), for this environment only. They
// reach each layer through the paths the catalog's patches already take:
//
//   matching  exposure-read.ts adds them to the catalog it matches against,
//             so the advisory's exposure is "patched" here and Protect,
//             retire and the detail's hits work as for any patch
//   Edge      rules/serve.ts edgeWafWithRules makes their ids known to the
//             rules engine's pack override and hands the packs to the
//             platform policy (waf-policy.ts edgeWafPolicy rulePacks), which
//             sends a pack only while it is on
//   SDK       rules/serve.ts raspWithRules puts the rules in the app's
//             signed config (rasp/config.ts raspConfigBody `rules`)
//
// Read per environment with a short cache, so a policy or config read for
// many apps costs one query; an approval or removal clears it here and other
// processes see it within the cache time.

const CACHE_MS = 10_000;
const cache = new Map<string, { at: number; rows: { id: string; advisory: string; edgePack: unknown; sdkRule: unknown }[] }>();

/** Forgets the environment's cached patches (after an approval or removal). */
export function forgetEnvironmentPatches(databaseConfigId: string): void {
	cache.delete(databaseConfigId);
}

async function approvedRows(databaseConfigId: string, now = Date.now()) {
	const hit = cache.get(databaseConfigId);
	if (hit && now - hit.at < CACHE_MS) return hit.rows;
	const rows = await prisma.virtualPatchDraft.findMany({
		where: { databaseConfigId, status: "approved" },
		select: { id: true, advisory: true, edgePack: true, sdkRule: true },
		orderBy: { decidedAt: "asc" },
		take: MAX_APPROVED_PER_ENVIRONMENT,
	});
	if (cache.size > 1000) cache.clear();
	cache.set(databaseConfigId, { at: now, rows });
	return rows;
}

/** The environment's approved patches that may be delivered, beside the catalog in force. Throws when they cannot be read. */
export async function environmentPatches(databaseConfigId: string): Promise<EnvironmentPatch[]> {
	const rows = await approvedRows(databaseConfigId);
	if (!rows.length) return [];
	return deliverablePatches(rows, { packs: getEdgeRulePacks(), sdkRules: getSdkPatchRules() });
}

/** The environment's Edge packs. */
export async function environmentEdgePacks(databaseConfigId: string): Promise<EdgeRulePack[]> {
	return (await environmentPatches(databaseConfigId)).flatMap((p) => (p.pack ? [p.pack] : []));
}

/** The environment's SDK rules as one app gets them (block only where Known CVEs switched that app's SDK patch to block). */
export async function environmentSdkRulesFor(databaseConfigId: string, app: string): Promise<SdkPatchRule[]> {
	const patches = (await environmentPatches(databaseConfigId)).filter((p) => p.rule);
	if (!patches.length) return [];
	const blocking = await prisma.virtualPatchProtection.findMany({
		where: { databaseConfigId, asset: app, layer: "sdk", mode: "block", retiredAt: null, advisory: { in: patches.map((p) => p.advisory) } },
		select: { advisory: true },
		take: MAX_APPROVED_PER_ENVIRONMENT,
	});
	return sdkRulesForApp(patches, new Set(blocking.map((b) => b.advisory)));
}
