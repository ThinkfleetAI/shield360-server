"use client";

import { Suspense } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Flame } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import RuntimeEvents from "@/components/(playground)/detections/runtime-events";
import RaspAttacksView from "@/components/(playground)/security/rasp/rasp-attacks";
import HostAgentView from "@/components/(playground)/security/hosts/host-agent-view";
import FeatureAccess from "@/components/rbac/feature-access";
import { useModuleAccess } from "@/features/module-access";
import getMessage from "@/constants/messages";
import { PROTECTION_LAYERS, protectionLayerOf, type ProtectionLayer } from "@/lib/security/protection-events";

const HEADER_TONE = "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300";
const CHIP = "rounded-full border px-2.5 py-1 text-xs font-medium";
const CHIP_ON = "border-stone-900 bg-stone-900 text-white dark:border-white dark:bg-white dark:text-stone-950";
const CHIP_OFF = "border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800";

// SHIELD: security consolidation — Security → App protection → Events: what
// the Edge firewall, runtime protection and the host agent caught, one layer
// at a time (lib/security/protection-events.ts has the addresses). Each layer
// is the view its old page rendered, behind that page's gate; the routes
// authorize as before. The free app-protection tool (no Security module) sees
// WAF and RASP, as it saw their pages; the host agent needs Security.
function EventsBody() {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const pathname = usePathname() || "/security/events";
	const hostsLocked = useModuleAccess().lockedModuleForApi("/api/host-agent/hosts", "GET") !== null;
	const layers = PROTECTION_LAYERS.filter((l) => l !== "host" || !hostsLocked);
	const asked = protectionLayerOf(params?.get("layer"));
	const layer: ProtectionLayer = layers.includes(asked) ? asked : "waf";
	// Another layer drops this layer's filters: they mean nothing there.
	const open = (next: ProtectionLayer) => router.replace(next === "waf" ? pathname : `${pathname}?layer=${next}`, { scroll: false });
	return (
		<>
			<div className="flex flex-wrap items-center gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<div role="group" aria-label={m.PEV_LAYERS_LABEL} className="flex flex-wrap gap-1.5">
					{layers.map((l) => (
						<button key={l} type="button" aria-pressed={layer === l} onClick={() => l !== layer && open(l)} className={`${CHIP} ${layer === l ? CHIP_ON : CHIP_OFF}`}>
							{m.PEV_LAYER_LABELS[l]}
						</button>
					))}
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.PEV_LAYER_PURPOSE[layer]}</p>
			</div>
			{layer === "waf" ? (
				<FeatureAccess access="compliance.dataprotection.view" requireProject>
					<RuntimeEvents only="waf" />
				</FeatureAccess>
			) : layer === "rasp" ? (
				<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
					<FeatureAccess access="compliance.dataprotection.view" requireProject>
						<RaspAttacksView />
					</FeatureAccess>
				</section>
			) : (
				<FeatureAccess access="collector.read" requireProject>
					<section className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
						<HostAgentView />
					</section>
				</FeatureAccess>
			)}
		</>
	);
}

export default function ProtectionEventsPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.WORKSPACE_SECTION_APP_PROTECTION} title={m.PEV_PAGE_TITLE} description={m.PEV_PAGE_DESCRIPTION} icon={<Flame className="h-4 w-4" />} tone={HEADER_TONE} />
			<Suspense fallback={null}>
				<EventsBody />
			</Suspense>
		</div>
	);
}
