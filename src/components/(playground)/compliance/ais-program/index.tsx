"use client";

/**
 * SHIELD: Compliance → AIS program (NAIC AI Risk Evaluation Supplement,
 * Exhibit B). The organisation's program in four tabs — Program (filing
 * profile and documents), Governance (bodies, accountable roles,
 * subject-matter experts), Training, and Exhibit B — on one load of
 * /api/governance/ais-program. ?tab=<key> opens a tab. Organisation-scoped:
 * it reloads when the organisation changes. The server checks every
 * permission; a role without it reads everything and sees no forms.
 */

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { ErrorBox } from "@/components/(playground)/compliance/management-system-parts";
import getMessage from "@/constants/messages";
import type { AisProgram } from "@/lib/platform/governance/ais-program";
import type { FilingProfile } from "@/lib/platform/governance/ais-program/types";
import { getCurrentOrganisation } from "@/selectors/organisation";
import { useRootStore } from "@/store";
import { ExhibitBPanel } from "./exhibit-b-tab";
import { CommitteesPanel, PeoplePanel, type ReviewOption } from "./governance-tab";
import { BASE, call } from "./parts";
import { DocumentsPanel, FilingProfilePanel } from "./program-tab";
import { TrainingPanel } from "./training-tab";

type Data = AisProgram & { profile: FilingProfile | null; reviews: ReviewOption[]; canManage: boolean; canLinkReviews: boolean };

const TABS = ["program", "governance", "training", "exhibit_b"] as const;
type Tab = (typeof TABS)[number];

export default function AisProgramPage() {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const organisation = useRootStore(getCurrentOrganisation);
	const requested = params.get("tab");
	const tab: Tab = (TABS as readonly string[]).includes(requested ?? "") ? (requested as Tab) : "program";
	const [data, setData] = useState<Data | null>(null);
	const [err, setErr] = useState("");
	const load = useCallback(async () => {
		const result = await call<Data>("GET", BASE);
		if (!result.ok) return setErr(result.err || m.AIS_LOAD_FAILED);
		setErr("");
		setData(result.data);
	}, [m.AIS_LOAD_FAILED]);
	useEffect(() => {
		setData(null);
		load();
	}, [load, organisation?.id]);
	const select = (next: Tab) => router.replace(`${pathname}?tab=${next}`, { scroll: false });

	if (err && !data) return <ErrorBox message={err} onRetry={load} />;
	if (!data) return <IntermediateState type="loading" />;
	const current = data.current;
	return (
		<div className="flex flex-col gap-4">
			<div role="tablist" aria-label={m.AIS_PAGE_TITLE} className="flex gap-1 border-b border-stone-200 dark:border-stone-800">
				{TABS.map((key) => (
					<button
						key={key}
						type="button"
						role="tab"
						aria-selected={tab === key}
						onClick={() => select(key)}
						className={`-mb-px border-b-2 px-3 py-1.5 text-sm ${tab === key ? "border-sky-600 font-medium text-stone-900 dark:text-stone-100" : "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200"}`}
					>
						{m.AIS_TABS[key]}
					</button>
				))}
			</div>
			{data.canManage ? null : <p className="text-xs text-stone-500 dark:text-stone-400">{m.AIS_READ_ONLY}</p>}
			{tab === "program" ? (
				<>
					<FilingProfilePanel key={data.profile?.updatedAt ?? "none"} profile={data.profile} canManage={data.canManage} onSaved={load} />
					<DocumentsPanel documents={data.documents} committees={data.committees} canManage={data.canManage} onChanged={load} />
				</>
			) : null}
			{tab === "governance" ? (
				<>
					<CommitteesPanel committees={data.committees} documents={current} reviews={data.reviews} canManage={data.canManage} canLinkReviews={data.canLinkReviews} onChanged={load} />
					<PeoplePanel kind="accountable_role" people={data.accountableRoles} committees={data.committees} canManage={data.canManage} onChanged={load} />
					<PeoplePanel kind="sme" people={data.subjectMatterExperts} committees={data.committees} canManage={data.canManage} onChanged={load} />
				</>
			) : null}
			{tab === "training" ? <TrainingPanel training={data.training} documents={current} canManage={data.canManage} onChanged={load} /> : null}
			{tab === "exhibit_b" ? <ExhibitBPanel documents={current} /> : null}
		</div>
	);
}
