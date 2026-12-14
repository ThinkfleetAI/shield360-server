"use client";

/**
 * SHIELD: central policy — one enforcement tab of Compliance → Policies, with
 * the scope bar above it and the loading, forbidden and failed states of the
 * policy being edited. Wrap the tabs in EnforcementPolicyProvider so drafts
 * survive moving between them.
 */

import getMessage from "@/constants/messages";
import { Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import ScopeBar from "@/components/(playground)/compliance/enforcement/scope-bar";
import SensitiveDataTab from "@/components/(playground)/compliance/enforcement/sensitive-data-tab";
import AiToolsTab from "@/components/(playground)/compliance/enforcement/ai-tools-tab";
import CodingAgentsTab from "@/components/(playground)/compliance/enforcement/coding-agents-tab";
import { useEnforcementPolicy } from "@/components/(playground)/compliance/enforcement/state";
// SHIELD: change control — freeze and approval banner, and the version history.
import { ChangeControlBanner } from "@/components/(playground)/compliance/change-control/parts";
import PolicyHistory from "@/components/(playground)/compliance/change-control/policy-history";

export { EnforcementPolicyProvider } from "@/components/(playground)/compliance/enforcement/state";

export type EnforcementTabName = "sensitive-data" | "ai-tools" | "coding-agents";

export default function EnforcementTab({ tab }: { tab: EnforcementTabName }) {
	const m = getMessage();
	const { blocking, reload } = useEnforcementPolicy();
	let body: React.ReactNode;
	if (blocking?.state === "loading") body = <Loading />;
	else if (blocking?.state === "forbidden") body = <Forbidden message={blocking.message} />;
	else if (blocking?.state === "error") body = <Failed message={blocking.message || m.CENTRAL_POLICY_LOAD_FAILED} onRetry={reload} />;
	else if (tab === "sensitive-data") body = <SensitiveDataTab />;
	else if (tab === "ai-tools") body = <AiToolsTab />;
	else body = <CodingAgentsTab />;
	return (
		<div className="mx-auto w-full max-w-5xl space-y-4">
			<ChangeControlBanner />
			<ScopeBar />
			{body}
			{blocking ? null : <PolicyHistory />}
		</div>
	);
}
