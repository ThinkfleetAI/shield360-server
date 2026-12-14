"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import getMessage from "@/constants/messages";
import { LICENSE_BANNER_STATES } from "@/lib/licensing/types";
import { cn } from "@/lib/utils";
import { useLicenseSnapshot } from "./license-status-provider";

// SHIELD: licensing — the app-wide notice on a self-hosted deployment whose
// licence is expiring, expired, missing or invalid. Nothing renders on SaaS.

export const LICENSE_PAGE_PATH = "/settings/license";

export default function LicenseBanner() {
	const m = getMessage();
	const { required, banner } = useLicenseSnapshot();
	if (!required || !banner) return null;
	const showState = LICENSE_BANNER_STATES.includes(banner.state);
	// SHIELD: a trial is always announced, with its end date, so nobody is
	// surprised when the pilot's licence runs out.
	const trial = banner.trial && banner.state !== "invalid" ? m.LICENSE_TRIAL_ENDS(banner.trial.expiresAt.slice(0, 10)) : null;
	if (!showState && !banner.seatsExceeded && !trial) return null;
	const blocking = banner.state === "read_only" || (banner.state === "invalid" && !banner.daysLeft);
	const stateText = showState ? m.LICENSE_BANNER(banner.state, banner.daysLeft) : banner.seatsExceeded ? m.LICENSE_BANNER_SEATS_EXCEEDED : "";
	const text = trial ? [`${trial}.`, stateText].filter(Boolean).join(" ") : stateText;

	return (
		<div
			role={blocking ? "alert" : "status"}
			className={cn(
				"flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-[13px]",
				blocking
					? "border-red-200 bg-red-50 text-red-800 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-200"
					: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200"
			)}
		>
			<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">
				{text}
				{showState && banner.seatsExceeded ? ` ${m.LICENSE_BANNER_SEATS_EXCEEDED}` : null}
			</span>
			<Link href={LICENSE_PAGE_PATH} className="shrink-0 font-medium underline underline-offset-2">
				{m.LICENSE_BANNER_LINK}
			</Link>
		</div>
	);
}
