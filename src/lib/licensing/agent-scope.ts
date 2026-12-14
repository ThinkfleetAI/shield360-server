import getMessage from "@/constants/messages";
import type { AuthenticatedCollector } from "@/lib/platform/collector/enrollment";
import { environmentOf } from "@/lib/platform/collector/enforcement-store";
import { entitlementsFor } from "@/lib/modules/entitlements";
import { licenseRequired } from "@/lib/licensing/required";
import { loadSigningKey, type SigningKey } from "@/lib/licensing/issue";
import { MODULE_IDS, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: open-core agents — what the entitlement and pack routes need about
// an authenticated device: its organisation and project (from the device's
// own environment, never from the request), the modules the organisation
// holds, and a licence signing key fit to sign. Each failure is the answer
// the route gives.

export type AgentScope = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	modules: ModuleId[];
	signing: Extract<SigningKey, { ok: true }>;
};

const refuse = (status: number, err: string, code: string) =>
	Response.json({ err, code }, { status, headers: { "Cache-Control": "no-store" } });

/** The device's scope, or the response that refuses it. */
export async function agentScope(collector: AuthenticatedCollector): Promise<[Response, null] | [null, AgentScope]> {
	const m = getMessage();
	// A self-hosted platform cannot sign with Shield360's key: its agents use
	// the deployment's licence (SHIELD360_LICENSE).
	if (licenseRequired()) return [refuse(404, m.AGENT_ENTITLEMENT_NOT_OFFERED, "not_offered"), null];
	const signing = loadSigningKey();
	if (!signing.ok) {
		// Never the key, and not its problem either: that is for the issuer page.
		console.error("agent entitlement: the licence signing key is not fit to sign");
		return [refuse(503, m.AGENT_ENTITLEMENT_SIGNING_UNAVAILABLE, "signing_unavailable"), null];
	}
	let environment: Awaited<ReturnType<typeof environmentOf>>;
	try {
		environment = await environmentOf(collector.databaseConfigId);
	} catch {
		return [refuse(500, m.OPERATION_FAILED, "failed"), null];
	}
	const organisationId = environment?.project?.organisationId;
	const projectId = environment?.project?.id;
	if (!organisationId || !projectId) return [refuse(404, m.AGENT_ENTITLEMENT_NO_ORGANIZATION, "no_organization"), null];
	const entitlements = await entitlementsFor(organisationId);
	// Unknown is not "nothing": a 14-day entitlement is not signed from it.
	if (entitlements.enforced && !entitlements.known) {
		return [refuse(503, m.AGENT_ENTITLEMENT_MODULES_UNKNOWN, "modules_unknown"), null];
	}
	const modules = entitlements.enforced ? entitlements.modules : [...MODULE_IDS];
	return [null, { organisationId, projectId, databaseConfigId: collector.databaseConfigId, modules, signing }];
}
