"use client";

import { useSearchParams } from "next/navigation";
import { ClipboardList } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import AiInventoryAsset from "@/components/(playground)/compliance/ai-inventory-asset";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: one AI inventory asset.
export default function AiInventoryAssetPage() {
	const m = getMessage();
	const key = useSearchParams().get("key") || "";
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.INVENTORY_PAGE_TITLE}
				title={m.INVENTORY_ASSET_PAGE_TITLE}
				description={m.INVENTORY_ASSET_PAGE_DESCRIPTION}
				icon={<ClipboardList className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<AiInventoryAsset assetKey={key} />
			</section>
		</div>
	);
}
