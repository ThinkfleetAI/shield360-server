"use client";

/**
 * Alerts: the inbox of fired alerts, the rules that raise them, and the
 * channels they are sent to. Rules and the inbox belong to the current
 * project; channels to the organisation.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import getMessage from "@/constants/messages";
// SHIELD: navigation v2 — these tabs are the Alerts hub's, drawn above the page.
import { useNavV2 } from "@/components/(playground)/sidebar/nav-version";

const HEADER_TONE = "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300";

export default function AlertsShell({ children }: { children: React.ReactNode }) {
	const m = getMessage();
	const pathname = usePathname();
	const navV2 = useNavV2();
	const tabs = [
		{ href: "/alerts", label: m.ALERTS_TAB_INBOX },
		// SHIELD: incidents and on-call.
		{ href: "/alerts/incidents", label: m.ALERTS_TAB_INCIDENTS },
		{ href: "/alerts/on-call", label: m.ALERTS_TAB_ON_CALL },
		{ href: "/alerts/rules", label: m.ALERTS_TAB_RULES },
		{ href: "/alerts/channels", label: m.ALERTS_TAB_CHANNELS },
		// SHIELD: alert silences.
		{ href: "/alerts/maintenance", label: m.ALERTS_TAB_MAINTENANCE },
		{ href: "/alerts/routing", label: m.ALERTS_TAB_ROUTING },
		// SHIELD: automation workflows.
		{ href: "/alerts/workflows", label: m.ALERTS_TAB_WORKFLOWS },
		// SHIELD: managed services.
		{ href: "/alerts/findings", label: m.ALERTS_TAB_PROVIDER_FINDINGS },
	];
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.ALERTS_EYEBROW} title={m.ALERTS_TITLE} description={m.ALERTS_DESCRIPTION} icon={<Bell className="h-4 w-4" />} tone={HEADER_TONE} />
			{navV2 ? null : <nav aria-label={m.ALERTS_TITLE} className="flex gap-1 border-b border-stone-200 px-4 dark:border-stone-800">
				{tabs.map((tab) => {
					const active = pathname === tab.href;
					return (
						<Link
							key={tab.href}
							href={tab.href}
							aria-current={active ? "page" : undefined}
							className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500 ${
								active
									? "border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100"
									: "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"
							}`}
						>
							{tab.label}
						</Link>
					);
				})}
			</nav>}
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{children}</section>
		</div>
	);
}
