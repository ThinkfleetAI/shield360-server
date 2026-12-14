import { notFound } from "next/navigation";
import { Scale } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import TrueUpReport from "@/components/(playground)/settings/usage/true-up-report";
import getMessage from "@/constants/messages";
import { usesBase316 } from "@/lib/base316/config";
import { licenseRequired } from "@/lib/licensing/required";

// SHIELD: usage true-up — Settings → True-up. Only where something is bought:
// a self-hosted licence or the hosted plan. GET /api/usage/true-up enforces
// `billing.read`; this page is presentation only.

const HEADER_TONE = "border-primary/20 bg-primary/10 text-primary dark:border-primary/30 dark:bg-primary/15";

export const dynamic = "force-dynamic";

export default function TrueUpPage() {
	if (!licenseRequired() && !usesBase316()) notFound();
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.TRUE_UP_PAGE_EYEBROW}
				title={m.TRUE_UP_PAGE_TITLE}
				description={m.TRUE_UP_PAGE_DESCRIPTION}
				icon={<Scale className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
				<div className="mx-auto flex w-full max-w-5xl flex-col">
					<TrueUpReport />
				</div>
			</section>
		</div>
	);
}
