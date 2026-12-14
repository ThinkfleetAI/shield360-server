"use client";

import { KeyRound } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import IdentityProviders from "@/components/(playground)/security/identity-providers/identity-providers";
import FeatureAccess from "@/components/rbac/feature-access";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";

// SHIELD: identity-aware access — Security → Identity providers (Edge
// sign-in). The routes authorize; this only shows and edits.
export default function IdentityProvidersPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_WAF} title={m.IDP_TITLE} description={m.IDP_DESCRIPTION} icon={<KeyRound className="h-4 w-4" />} tone={HEADER_TONE} />
			<FeatureAccess access="collector.read" requireProject>
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<IdentityProviders />
				</section>
			</FeatureAccess>
		</div>
	);
}
