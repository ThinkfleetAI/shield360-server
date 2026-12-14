"use client";

import { Handshake } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Vendors from "@/components/(playground)/vendors/vendors";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Compliance program → Vendors: third-party vendor oversight for the
// current environment, and the organisation's vendor procurement standard.
export default function VendorsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.NAV_GROUP_GOVERN}
				title={m.VENDORS_TITLE}
				description={m.VENDORS_DESCRIPTION}
				icon={<Handshake className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Vendors />
			</section>
		</div>
	);
}
