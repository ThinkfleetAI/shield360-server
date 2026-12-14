"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Radar } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import Filter from "@/components/(playground)/filter";
import CollectorFleet from "@/components/(playground)/collector/fleet";
import CollectorFlow from "@/components/(playground)/collector/flow";
import CollectorOverview from "@/components/(playground)/collector/overview";
import SubjectFilter, { useSubject } from "@/components/(playground)/collector/subject-filter";
import CollectorWebsites from "@/components/(playground)/collector/websites";
import UnapprovedAi from "@/components/(playground)/collector/unapproved-ai";
import getMessage from "@/constants/messages";

type Tab = "overview" | "websites" | "flow" | "fleet";

const HEADER_TONE =
	"border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const PILL_TAB_ACTIVE =
	"border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-200";

function coerceTab(value: string | null): Tab {
	if (value === "websites") return "websites";
	if (value === "flow") return "flow";
	if (value === "fleet") return "fleet";
	return "overview";
}

function PillTab({
	active,
	label,
	onClick,
}: {
	active: boolean;
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			aria-pressed={active}
			className={`inline-flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium transition ${
				active
					? PILL_TAB_ACTIVE
					: "border-stone-200 bg-stone-50 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
			}`}
		>
			<span>{label}</span>
		</button>
	);
}

export default function VisibilityPage() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const [activeTab, setActiveTabState] = useState<Tab>(() => coerceTab(searchParams.get("tab")));
	const [subject, setSubject] = useSubject();

	useEffect(() => {
		// SHIELD: setup moved to Settings; old links and bookmarks land there.
		if (searchParams.get("tab") === "setup") {
			router.replace("/settings/collection");
			return;
		}
		setActiveTabState(coerceTab(searchParams.get("tab")));
	}, [searchParams, router]);

	const setActiveTab = useCallback(
		(tab: Tab) => {
			setActiveTabState(tab);
			const params = new URLSearchParams(window.location.search);
			if (tab === "overview") params.delete("tab");
			else params.set("tab", tab);
			const qs = params.toString();
			router.replace(`/visibility${qs ? `?${qs}` : ""}`, { scroll: false });
		},
		[router]
	);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_MONITOR}
				title={m.VISIBILITY_TITLE}
				description={m.VISIBILITY_PURPOSE}
				icon={<Radar className="h-4 w-4" />}
				tone={HEADER_TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<PillTab
							active={activeTab === "overview"}
							label={m.VISIBILITY_TAB_OVERVIEW}
							onClick={() => setActiveTab("overview")}
						/>
						<PillTab
							active={activeTab === "websites"}
							label={m.VISIBILITY_TAB_WEBSITES}
							onClick={() => setActiveTab("websites")}
						/>
						<PillTab
							active={activeTab === "flow"}
							label={m.VISIBILITY_TAB_FLOW}
							onClick={() => setActiveTab("flow")}
						/>
						<PillTab
							active={activeTab === "fleet"}
							label={m.VISIBILITY_TAB_FLEET}
							onClick={() => setActiveTab("fleet")}
						/>
					</div>
				}
			/>

			{/* SHIELD: the setup tab moved to /settings/collection. */}
			<section className="flex min-h-0 flex-1 flex-col overflow-hidden">
				<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
					{/* The collector list is already per machine and person. */}
					{activeTab === "fleet" ? <span /> : <SubjectFilter subject={subject} onChange={setSubject} />}
					<Filter />
				</div>
				<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					{activeTab === "fleet" ? (
						<CollectorFleet />
					) : activeTab === "websites" ? (
						<CollectorWebsites subject={subject} onSubject={setSubject} />
					) : activeTab === "flow" ? (
						<CollectorFlow subject={subject} onSubject={setSubject} />
					) : (
						<>
							{/* SHIELD: organisation-wide, so shown only when no person or computer is picked. */}
							{!subject.userName && !subject.hostName ? <UnapprovedAi /> : null}
							<CollectorOverview subject={subject} />
						</>
					)}
				</div>
			</section>
		</div>
	);
}
