import { randomBytes } from "crypto";
import { decryptValue, encryptValue } from "@/utils/crypto";
import prisma from "@/lib/prisma";
import {
	type CollectorPolicy,
	collectorPolicyFromRow,
	DEFAULT_COLLECTOR_POLICY,
	DEFAULT_EDIT_POLICY,
	DEFAULT_INJECTION_MODE,
	failClosedApplies,
} from "@/lib/platform/collector/policy-model";
import { DEFAULT_AI_GUARD, DEFAULT_AI_WARN_OVERRIDE } from "@/lib/platform/collector/ai-guard";
import { effectiveEnforcementPolicy } from "@/lib/platform/collector/enforcement-store";
import { withEnforcement } from "@/lib/platform/collector/enforcement-settings";

// The collector policy of one environment (database config), as every reader
// sees it: the collection levels from its collector_policy row, and the
// enforcement settings (sensitive data, AI tools, coding agents) from the
// organisation's enforcement policy with this environment's overrides — see
// enforcement-store.ts. The shape, defaults and validators live in
// policy-model.ts and are re-exported here.
export * from "@/lib/platform/collector/policy-model";

export async function getCollectorPolicy(
	databaseConfigId: string
): Promise<CollectorPolicy> {
	const row = await prisma.collectorPolicy.findUnique({
		where: { databaseConfigId },
	});
	const legacy = row ? collectorPolicyFromRow(row) : { ...DEFAULT_COLLECTOR_POLICY };
	// SHIELD: central policy — enforcement comes from the organisation's policy.
	const { view } = await effectiveEnforcementPolicy(databaseConfigId, legacy);
	return withEnforcement(legacy, view);
}

export async function updateCollectorPolicy(
	databaseConfigId: string,
	policy: CollectorPolicy,
	userId: string
): Promise<CollectorPolicy> {
	const data = {
		browsingLevel: policy.browsing,
		netObserve: policy.netObserve,
		fingerprintKeys: policy.netObserve && policy.fingerprintKeys,
		// SHIELD: AI software inventory.
		aiSoftware: policy.aiSoftware !== false,
		agentGuard: policy.agentGuard,
		agentGuardFiles: policy.agentGuardFiles,
		guardFailClosed:
			failClosedApplies(policy.agentGuard, policy.aiGuard ?? DEFAULT_AI_GUARD) && policy.guardFailClosed === true,
		editRules: JSON.stringify((policy.editPolicy ?? DEFAULT_EDIT_POLICY).rules),
		editCostPatterns: (policy.editPolicy ?? DEFAULT_EDIT_POLICY).costPatterns,
		contentCapture: policy.contentCapture ?? "full",
		injectionMode: policy.injectionMode ?? DEFAULT_INJECTION_MODE,
		gatewayInjectionMode: policy.gatewayInjectionMode ?? DEFAULT_INJECTION_MODE,
		injectionLlmCheck: policy.injectionLlmCheck === true,
		aiGuard: policy.aiGuard ?? DEFAULT_AI_GUARD,
		aiGuardKinds: JSON.stringify(policy.aiGuardKinds ?? {}),
		aiTools: JSON.stringify(policy.aiTools ?? {}),
		aiWarnOverride: policy.aiWarnOverride ?? DEFAULT_AI_WARN_OVERRIDE,
		updatedByUserId: userId,
	};
	const row = await prisma.collectorPolicy.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, ...data },
		update: data,
	});
	return collectorPolicyFromRow(row);
}

/**
 * The organisation's key for fingerprinting what guards find — made on first
 * use, kept encrypted, and handed only to its own enrolled machines (collector
 * token) and apps (API key). Two callers racing to make it both end up with
 * whichever was saved first.
 */
export async function getGuardFingerprintKey(databaseConfigId: string): Promise<string> {
	const read = async () =>
		(
			await prisma.collectorPolicy.findUnique({
				where: { databaseConfigId },
				select: { guardFingerprintKey: true },
			})
		)?.guardFingerprintKey;

	let stored = await read();
	if (!stored) {
		const fresh = encryptValue(randomBytes(32).toString("hex"));
		await prisma.collectorPolicy.upsert({
			where: { databaseConfigId },
			create: { databaseConfigId, guardFingerprintKey: fresh },
			update: {},
		});
		await prisma.collectorPolicy.updateMany({
			where: { databaseConfigId, guardFingerprintKey: null },
			data: { guardFingerprintKey: fresh },
		});
		stored = await read();
	}
	if (!stored) throw new Error("No fingerprint key could be made.");
	return decryptValue(stored);
}
