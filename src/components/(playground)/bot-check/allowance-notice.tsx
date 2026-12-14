"use client";

import Link from "next/link";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import getMessage from "@/constants/messages";
import type { BotCheckAllowanceView } from "@/lib/billing/bot-check";

// SHIELD: Shield360 Bot Check — what the plan includes, on the Bot Check page:
// sites across the organization's environments and this month's checks. Past
// the allowance it says forms keep working; past the hard ceiling it says
// siteverify refuses. The server decides all of it (lib/base316/bot-check.ts);
// this only shows it. Absent where nothing is limited.

const INFO = "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200";
const OVER = "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200";
const REFUSED = "border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200";

export default function BotCheckAllowanceNotice({ allowance }: { allowance: BotCheckAllowanceView | null | undefined }) {
	const m = getMessage();
	if (!allowance) return null;
	const { sites, checks } = allowance;
	const tone = checks?.refused ? REFUSED : checks?.over ? OVER : INFO;
	return (
		<div
			role={checks?.over ? "alert" : "status"}
			data-testid="bot-check-allowance"
			className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-4 py-2 text-xs ${tone}`}
		>
			<span className="font-medium">{m.BOT_CHECK_USAGE_TITLE}</span>
			{checks ? <span>{m.BOT_CHECK_USAGE(checks.used, checks.allowed)}</span> : null}
			{sites.limit !== null ? <span>{m.BOT_CHECK_USAGE_SITES(sites.used, sites.limit)}</span> : null}
			{checks?.refused ? (
				<span>{m.BOT_CHECK_USAGE_CEILING(checks.resetsAt)}</span>
			) : checks?.over ? (
				<span>{m.BOT_CHECK_USAGE_OVER(checks.resetsAt)}</span>
			) : null}
			<Link href={MODULE_UPGRADE_ROUTES.hosted} className="font-medium underline underline-offset-2">
				{m.BOT_CHECK_UPGRADE}
			</Link>
		</div>
	);
}
