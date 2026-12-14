"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpCircle } from "lucide-react";
import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { UPGRADE_REQUIRED_EVENT, type UpgradeRequiredDetail } from "@/utils/upgrade-required";

/** Where an upgrade is bought: Settings → Billing (hosted SaaS only). */
export const BILLING_ROUTE = "/settings/billing";
/** SHIELD: product modules — where a self-hosted deployment installs a module licence. */
export const LICENSE_ROUTE = "/settings/license";

/**
 * Shown when a request is refused because the plan does not cover it. Mounted
 * once by the feature-access provider; in CE nothing ever opens it.
 */
export function UpgradePromptHost({ selfHosted = false }: { selfHosted?: boolean } = {}) {
	const m = getMessage();
	const [detail, setDetail] = useState<UpgradeRequiredDetail | null>(null);

	useEffect(() => {
		const onUpgrade = (event: Event) => setDetail((event as CustomEvent<UpgradeRequiredDetail>).detail || {});
		window.addEventListener(UPGRADE_REQUIRED_EVENT, onUpgrade);
		return () => window.removeEventListener(UPGRADE_REQUIRED_EVENT, onUpgrade);
	}, []);

	return (
		<Dialog open={detail !== null} onOpenChange={(open) => !open && setDetail(null)}>
			<DialogContent className="border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-950">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2 text-stone-950 dark:text-stone-50">
						<ArrowUpCircle className="h-4 w-4 text-primary" />
						{m.UPGRADE_PROMPT_TITLE}
					</DialogTitle>
					<DialogDescription className="text-stone-600 dark:text-stone-300">
						{detail?.message || m.UPGRADE_PROMPT_DEFAULT}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" size="sm" onClick={() => setDetail(null)}>
						{m.UPGRADE_PROMPT_DISMISS}
					</Button>
					<Button asChild size="sm" onClick={() => setDetail(null)}>
						{/* SHIELD: product modules — a self-hosted deployment adds modules by licence. */}
						<Link href={selfHosted ? LICENSE_ROUTE : BILLING_ROUTE}>{selfHosted ? m.MODULE_UPGRADE_CTA_LICENSE : m.UPGRADE_PROMPT_CTA}</Link>
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
