"use client";

import { MailWarning } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import EmailSafetySettings from "@/components/(playground)/settings/email-safety/email-safety-settings";
// SHIELD: email connectors — Microsoft 365 and Google Workspace, above the switches.
import EmailConnectors from "@/components/(playground)/settings/email-safety/email-connectors";
import getMessage from "@/constants/messages";

const HEADER_TONE = "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: email safety — Settings → Email safety. The route authorizes; this only shows and edits.
export default function EmailSafetySettingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.DATA_RETENTION_EYEBROW} title={m.ESS_TITLE} description={m.ESS_DESCRIPTION} icon={<MailWarning className="h-4 w-4" />} tone={HEADER_TONE} />
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<EmailConnectors />
				<EmailSafetySettings />
			</section>
		</div>
	);
}
