"use client";

import dynamic from "next/dynamic";
import { Building2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";

const PartnerDashboard = dynamic(
	() => import("@/ee/components/partner/partner-dashboard"),
	{ ssr: false }
);

const m = getMessage();

// SHIELD: MSP partner — the partner dashboard. Shows all client organisations
// with key metrics and allows provisioning, suspending and entering them.
export default function PartnerPage() {
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.PARTNER_NAV}
				title={m.PARTNER_PAGE_TITLE}
				description={m.PARTNER_PAGE_DESCRIPTION}
				icon={<Building2 className="h-4 w-4" />}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<PartnerDashboard />
			</section>
		</div>
	);
}
