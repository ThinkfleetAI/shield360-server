"use client";

import { Bot } from "lucide-react";
import getMessage from "@/constants/messages";
import ConnectAppButton from "@/components/(playground)/workspaces/drawers/connect-app-sheet";

export default function NoSdkAgents() {
	return (
		<div className="flex flex-col items-center justify-center gap-4 rounded-lg border border-dashed border-stone-300 px-6 py-16 text-center dark:border-stone-700">
			<Bot className="h-10 w-10 text-stone-400 dark:text-stone-500" />
			<div className="max-w-md space-y-2">
				<h3 className="text-base font-semibold text-stone-900 dark:text-stone-100">
					{getMessage().AGENTS_NO_SDK_AGENTS_TITLE}
				</h3>
				<p className="text-sm text-stone-500 dark:text-stone-400">
					{getMessage().AGENTS_NO_SDK_AGENTS_DESCRIPTION}
				</p>
			</div>
			{/* SHIELD: workspace isolation — connecting an app is Engineering's setup page; here it opens in a panel. */}
			<ConnectAppButton />
		</div>
	);
}
