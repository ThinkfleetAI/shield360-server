"use client";

import Link from "next/link";
import { Sparkles } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import EvaluationConfiguration from "@/components/(playground)/evaluations/evaluation-configuration";
import ChatSettingsForm from "@/components/(playground)/chat/chat-settings-form";
import { useDemoSnapshot } from "@/components/(playground)/demo/demo-banner";
import getMessage from "@/constants/messages";

// SHIELD: navigation v2 — the models Shield360 uses for its own work, side by
// side. Each feature still stores its own provider, model and vault key; this
// page hosts their existing forms so they are set in one place.

const HEADER_TONE =
	"border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300";

function Section({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-3 border-b border-stone-200 pb-8 dark:border-stone-800">
			<div>
				<h2 className="text-sm font-semibold text-stone-900 dark:text-white">{title}</h2>
				<p className="text-[13px] text-stone-500 dark:text-stone-400">{description}</p>
			</div>
			{children}
		</section>
	);
}

export default function AiProvidersPage() {
	const m = getMessage();
	// Rex is off in the public demo, so its settings are too.
	const inDemo = Boolean(useDemoSnapshot());
	return (
		<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_SETTINGS}
				title={m.AI_PROVIDERS_TITLE}
				description={m.AI_PROVIDERS_DESCRIPTION}
				icon={<Sparkles className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<div className="flex w-full max-w-4xl flex-col gap-8 px-4 py-6">
				<Section title={m.AI_PROVIDERS_EVALUATIONS_TITLE} description={m.AI_PROVIDERS_EVALUATIONS_DESCRIPTION}>
					<EvaluationConfiguration />
				</Section>
				{inDemo ? null : (
					<Section title={m.AI_PROVIDERS_REX_TITLE} description={m.AI_PROVIDERS_REX_DESCRIPTION}>
						<ChatSettingsForm />
					</Section>
				)}
				<Section title={m.AI_PROVIDERS_ANALYST_TITLE} description={m.AI_PROVIDERS_ANALYST_DESCRIPTION}>
					<Link href="/settings/analyst" className="self-start text-[13px] font-medium text-stone-900 underline underline-offset-4 dark:text-white">
						{m.AI_PROVIDERS_ANALYST_LINK}
					</Link>
				</Section>
				<p className="text-[13px] text-stone-500 dark:text-stone-400">{m.AI_PROVIDERS_PLAYGROUND_NOTE}</p>
			</div>
		</div>
	);
}
