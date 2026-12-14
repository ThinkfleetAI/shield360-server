"use client";

import { Suspense, useCallback } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ScanFace } from "lucide-react";
import BotCheckAnalyticsView from "@/components/(playground)/bot-check/analytics";
import ManageBotCheck from "@/components/(playground)/bot-check/manage";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { BOT_CHECK_TABS, botCheckTab, type BotCheckTab } from "@/lib/platform/bot-check/links";

// SHIELD: Shield360 Bot Check — Protect → Bot Check, a tool of its own: how the
// checks are going (Analytics) and the sites and their keys (Sites). ?tab=
// picks the tab (lib/platform/bot-check/links.ts). Presentation only: the
// routes check the caller's permission and environment.

function BotCheckScreen() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const tab = botCheckTab(params?.get("tab"));
	const select = useCallback(
		(next: string) => {
			const query = new URLSearchParams(params?.toString() || "");
			query.set("tab", botCheckTab(next));
			router.replace(`${pathname}?${query.toString()}`, { scroll: false });
		},
		[params, pathname, router]
	);

	return (
		<div className="flex w-full flex-1 overflow-hidden">
			<div className="flex w-full grow flex-col overflow-auto rounded-sm text-stone-900 dark:text-stone-300">
				<FeaturePageHeader eyebrow={m.BOT_CHECK_EYEBROW} title={m.BOT_CHECK_TITLE} description={m.BOT_CHECK_INTRO} icon={<ScanFace className="size-4" />} />
				<Tabs value={tab} onValueChange={select} className="flex flex-col">
					<TabsList className="mx-4 mt-3 self-start">
						<TabsTrigger value={BOT_CHECK_TABS.analytics}>{m.BOT_CHECK_TAB_ANALYTICS}</TabsTrigger>
						<TabsTrigger value={BOT_CHECK_TABS.sites}>{m.BOT_CHECK_TAB_SITES}</TabsTrigger>
					</TabsList>
					<TabsContent value={BOT_CHECK_TABS.analytics} className="mt-0 p-4">
						<BotCheckAnalyticsView onManageSites={() => select(BOT_CHECK_TABS.sites as BotCheckTab)} />
					</TabsContent>
					<TabsContent value={BOT_CHECK_TABS.sites} className="mt-0">
						<ManageBotCheck embedded />
					</TabsContent>
				</Tabs>
			</div>
		</div>
	);
}

export default function BotCheckPage() {
	return (
		<Suspense>
			<BotCheckScreen />
		</Suspense>
	);
}
