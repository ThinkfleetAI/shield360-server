"use client";

import { Sparkles } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AnalystSettings from "@/components/(playground)/analyst/analyst-settings";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

// SHIELD: Settings → AI analyst. Organisation-wide: on or off, the severity it
// investigates on its own, budgets and caps, pseudonymisation, and the model
// it runs on (Rex's).
export default function AnalystSettingsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.ANALYST_SETTINGS_EYEBROW}
				title={m.ANALYST_SETTINGS_TITLE}
				description={m.ANALYST_SETTINGS_DESCRIPTION}
				icon={<Sparkles className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<AnalystSettings />
			</section>
		</div>
	);
}
