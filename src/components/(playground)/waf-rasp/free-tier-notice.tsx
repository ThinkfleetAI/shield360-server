"use client";

import Link from "next/link";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import getMessage from "@/constants/messages";
import type { FreeProtectionView } from "@/lib/billing/app-protection";

// SHIELD: free app protection — what the free tool includes, on WAF & RASP:
// the apps the plan protects, how long events are kept, and the month's
// stored events. Once the cap is reached it says that protection is still
// running and only storing has stopped. The server decides all of it
// (lib/base316/app-protection.ts); this only shows it. Absent with Security.

const INFO = "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200";
const CAPPED = "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200";

export default function FreeTierNotice({ freeTier }: { freeTier: FreeProtectionView | null | undefined }) {
	const m = getMessage();
	if (!freeTier) return null;
	const events = freeTier.events;
	const capped = Boolean(events?.capped);
	return (
		<div role={capped ? "alert" : "status"} data-testid="free-protection-notice" className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-4 py-2 text-xs ${capped ? CAPPED : INFO}`}>
			<span className="font-medium">{m.APP_PROTECTION_FREE_TITLE}</span>
			<span>{m.APP_PROTECTION_FREE_BODY(freeTier.limit, freeTier.apps)}</span>
			{freeTier.retentionDays !== null ? <span>{m.APP_PROTECTION_FREE_RETENTION(freeTier.retentionDays)}</span> : null}
			{events ? <span>{capped ? m.APP_PROTECTION_EVENTS_CAPPED(events.allowed, events.resetsAt) : m.APP_PROTECTION_EVENTS_USAGE(events.used, events.allowed)}</span> : null}
			<Link href={MODULE_UPGRADE_ROUTES.hosted} className="font-medium underline underline-offset-2">
				{m.APP_PROTECTION_UPGRADE}
			</Link>
		</div>
	);
}
