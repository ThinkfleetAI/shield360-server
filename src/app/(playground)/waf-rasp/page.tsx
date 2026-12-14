"use client";

import { Suspense, useEffect } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
// SHIELD: free app protection — what the free tool includes.
import FreeTierNotice from "@/components/(playground)/waf-rasp/free-tier-notice";
import AppsTab, { LayerGuide, ProtectionTiles } from "@/components/(playground)/waf-rasp/protection-overview";
import StatusLine from "@/components/(playground)/waf-rasp/status-line";
import { useProtection } from "@/components/(playground)/waf-rasp/use-protection";
import getMessage from "@/constants/messages";
import { appNameOf } from "@/lib/security/app-identity";
import { protectionView, type ProtectionView } from "@/lib/security/protection/shared";
import { wafRaspTabRedirect } from "@/lib/security/waf-rasp-links";

// SHIELD: protection overview — how every app is protected, by the Edge
// firewall, by runtime protection or not yet. WAF and RASP have their own pages
// (Security → WAF, Security → RASP); an old ?tab= link here is sent on to the
// page that now holds that tab. ?view= is the tiles' filter and ?app= one app.
// The routes authorize and validate; this only shows and edits.

const HEADER_TONE = "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300";

function ProtectionOverviewScreen() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const search = params?.toString() || "";
	const moved = wafRaspTabRedirect(search);
	const app = appNameOf(params?.get("app"));
	const view = protectionView(params?.get("view"));
	const { protection, failed, loadProtection, onRouteChanged } = useProtection();

	useEffect(() => {
		if (moved) router.replace(moved);
	}, [moved, router]);

	const navigate = (patch: Record<string, string>) => {
		const query = new URLSearchParams(search);
		for (const [key, value] of Object.entries(patch)) {
			if (value) query.set(key, value);
			else query.delete(key);
		}
		const rest = query.toString();
		router.replace(rest ? `${pathname}?${rest}` : pathname || "", { scroll: false });
	};

	if (moved) return null;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WAF_RASP_EYEBROW} title={m.PROTECTION_OVERVIEW_TITLE} description={m.PROTECTION_OVERVIEW_DESCRIPTION} icon={<ShieldCheck className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
				<div className="space-y-3 border-b border-stone-200 p-4 dark:border-stone-800">
					{protection ? (
						<ProtectionTiles overview={protection} view={view} onView={(next: ProtectionView) => navigate({ view: next === "all" ? "" : next })} />
					) : (
						<StatusLine loading={!failed} failed={failed} retry={loadProtection}>
							{null}
						</StatusLine>
					)}
					<FreeTierNotice freeTier={protection?.freeTier} />
					<LayerGuide />
				</div>
				<div className="flex flex-col gap-4 p-4">
					{protection ? <AppsTab overview={protection} view={view} app={app} onSelectApp={(next) => navigate({ app: next })} onChanged={onRouteChanged} /> : null}
				</div>
			</div>
		</div>
	);
}

// SHIELD: Suspense for the ?tab=, ?view= and ?app= it reads from the address.
export default function WafRaspPage() {
	return (
		<Suspense fallback={null}>
			<ProtectionOverviewScreen />
		</Suspense>
	);
}
