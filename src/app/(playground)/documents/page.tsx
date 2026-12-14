"use client";

// Documents: the document connectors (SharePoint, OneDrive, OneNote, Google Drive),
// which agents may read which of their folders, and what agents have read.
// Sources are added in Connectors; access is granted here.

import { useCallback, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FolderLock } from "lucide-react";
import { toast } from "sonner";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import DocumentsAccessPanel from "@/components/(playground)/documents/access-panel";
import DocumentsActivityPanel from "@/components/(playground)/documents/activity-panel";
import DocumentsSourcesPanel from "@/components/(playground)/documents/sources-panel";
import type { DocumentsOverview } from "@/components/(playground)/documents/types";
import getMessage from "@/constants/messages";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Tab = "sources" | "access" | "activity";
const TABS: Tab[] = ["sources", "access", "activity"];

const TONE = "border-teal-200 bg-teal-50 text-teal-700 dark:border-teal-900/70 dark:bg-teal-950/40 dark:text-teal-300";
const ACTIVE = "border-teal-300 bg-teal-50 text-teal-800 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-200";

export default function DocumentsPage() {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const tab = TABS.find((t) => t === params.get("tab")) || "sources";
	const overview = useFetchWrapper<DocumentsOverview>();

	const load = useCallback(() => {
		overview.fireRequest({ requestType: "GET", url: "/api/documents", responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => load(), [load]);

	// Back from Microsoft's sign-in (OneNote): say how it went, then tidy the address.
	const signedIn = params.get("signedIn");
	const signInError = params.get("signInError");
	useEffect(() => {
		if (!signedIn && !signInError) return;
		if (signedIn) toast.success(m.DOCUMENTS_SIGNED_IN_AS(signedIn), { id: "documents-sign-in" });
		else toast.error(signInError, { id: "documents-sign-in" });
		router.replace("/documents", { scroll: false });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [signedIn, signInError]);

	const data: DocumentsOverview = overview.data || { sources: [], grants: [], agents: [] };
	const labels: Record<Tab, string> = {
		sources: m.DOCUMENTS_TAB_SOURCES,
		access: m.DOCUMENTS_TAB_ACCESS,
		activity: m.DOCUMENTS_TAB_ACTIVITY,
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_DEVELOP}
				title={m.DOCUMENTS_TITLE}
				icon={<FolderLock className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex items-center gap-2">
						{TABS.map((t) => (
							<button
								key={t}
								type="button"
								onClick={() => router.replace(t === "sources" ? "/documents" : `/documents?tab=${t}`, { scroll: false })}
								className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
									tab === t
										? ACTIVE
										: "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300"
								}`}
							>
								{labels[t]}
							</button>
						))}
					</div>
				}
			/>
			<div className="border-b border-stone-200 px-4 py-2 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">{m.DOCUMENTS_INTRO}</div>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{tab === "sources" && <DocumentsSourcesPanel data={data} loading={overview.isLoading} onGrant={() => router.replace("/documents?tab=access", { scroll: false })} />}
				{tab === "access" && <DocumentsAccessPanel data={data} reload={load} />}
				{tab === "activity" && <DocumentsActivityPanel sources={data.sources} />}
			</div>
		</div>
	);
}
