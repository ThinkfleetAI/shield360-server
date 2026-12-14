"use client";

import { Contact } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AiAccountSettingsForm from "@/components/(playground)/ai-accounts/ai-account-settings";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Settings → AI account settings. Which AI organisations are the
// company's, and what of an AI account's email is kept.
export default function AiAccountSettingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.DATA_RETENTION_EYEBROW}
				title={m.AI_ACCOUNTS_SETTINGS_TITLE}
				description={m.AI_ACCOUNTS_SETTINGS_DESCRIPTION}
				icon={<Contact className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<AiAccountSettingsForm />
			</section>
		</div>
	);
}
