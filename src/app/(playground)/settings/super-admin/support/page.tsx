import { notFound } from "next/navigation";
import { LifeBuoy } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import SupportInbox from "@/components/(playground)/settings/super-admin/support-inbox";
import getMessage from "@/constants/messages";
import { canIssueLicenses } from "@/lib/licensing/issuer-access";
import { isPortalId } from "@/lib/portal/http";

// SHIELD: customer portal — Settings → Super admin → Support inbox. Cloud
// edition, platform administrators only; everyone else gets a 404.

export const dynamic = "force-dynamic";

const HEADER_TONE =
	"border-violet-200 bg-violet-50 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/40 dark:text-violet-300";

export default async function SupportInboxPage(props: { searchParams: Promise<{ ticket?: string }> }) {
	// SHIELD: Next.js 15 — searchParams arrive as a promise.
	const searchParams = await props.searchParams;
	if (!(await canIssueLicenses())) notFound();
	const m = getMessage();
	const ticket = isPortalId(searchParams.ticket) ? searchParams.ticket : null;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.LICENSE_ISSUER_EYEBROW}
				title={m.PORTAL_ADMIN_SUPPORT_TITLE}
				description={m.PORTAL_ADMIN_SUPPORT_DESCRIPTION}
				icon={<LifeBuoy className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<SupportInbox initialTicket={ticket} />
			</section>
		</div>
	);
}
