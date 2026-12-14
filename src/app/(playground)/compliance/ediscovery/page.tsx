"use client";

import { FolderSearch } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Ediscovery from "@/components/(playground)/compliance/ediscovery";
import getMessage from "@/constants/messages";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

// SHIELD: eDiscovery — cases, search, review sets and exports over held records.
export default function EdiscoveryPage() {
	const m = getMessage();
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.EDISCOVERY_EYEBROW}
				title={m.EDISCOVERY_TITLE}
				description={m.EDISCOVERY_DESCRIPTION}
				icon={<FolderSearch className="h-4 w-4" />}
				tone={HEADER_TONE}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<Ediscovery />
			</section>
		</div>
	);
}
