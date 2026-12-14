import { getCollectorPolicy, getGuardFingerprintKey } from "@/lib/platform/collector/policy";
import { guardCheckPolicyOf, type GuardCheckPolicy } from "./check";

// SHIELD: guard check API — an environment's policy, read at most every 30
// seconds per pod, as the MCP gateway reads its own. A failure to read it is
// thrown to the caller (the route answers 503): a check that cannot see the
// policy must not answer "allow" on its behalf.

const TTL_MS = 30_000;
const MAX_ENTRIES = 5000;
const cache = new Map<string, { at: number; policy: GuardCheckPolicy }>();

export async function guardCheckPolicy(tenantId: string): Promise<GuardCheckPolicy> {
	const cached = cache.get(tenantId);
	if (cached && Date.now() - cached.at < TTL_MS) return cached.policy;
	const collector = await getCollectorPolicy(tenantId);
	const fingerprintKey = await getGuardFingerprintKey(tenantId).catch(() => "");
	const policy = guardCheckPolicyOf(collector, fingerprintKey);
	if (cache.size >= MAX_ENTRIES) cache.clear();
	cache.set(tenantId, { at: Date.now(), policy });
	return policy;
}

/** For tests and after a policy change on this pod. */
export function resetGuardCheckPolicy(tenantId?: string) {
	if (tenantId) cache.delete(tenantId);
	else cache.clear();
}
