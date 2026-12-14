"use client";

// SHIELD: Investigate an issue — a workspace's own Investigate page. Opened
// empty, or prefilled from a problem, an incident or a case (?q=, ?apps=,
// ?from=, ?to=), or on one investigation (?id=, the link "Copy link" gives).
// The prefill only fills the box: nothing runs until the person starts it.

import { useRouter, useSearchParams } from "next/navigation";
import { SearchCheck } from "lucide-react";
import getMessage from "@/constants/messages";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import type { IssueWorkspace } from "@/lib/platform/analyst/issue/types";
import InvestigateIssue from "./investigate-issue";

const isoOrUndefined = (v: string | null) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);

export default function InvestigatePage({ workspace, path }: { workspace: IssueWorkspace; path: string }) {
	const m = getMessage();
	const params = useSearchParams();
	const router = useRouter();
	const q = params?.get("q") ?? "";
	const apps = (params?.get("apps") ?? "")
		.split(",")
		.map((a) => a.trim())
		.filter(Boolean)
		.slice(0, 5);
	const id = params?.get("id") ?? null;
	return (
		<div className="flex flex-col gap-4 p-4">
			<FeaturePageHeader title={m.ISSUE_PAGE_TITLE} description={workspace === "security" ? m.ISSUE_SECURITY_INTRO : m.ISSUE_PAGE_INTRO} icon={<SearchCheck className="size-4" />} />
			<p className="max-w-3xl text-sm text-stone-600 dark:text-stone-400">{workspace === "security" ? m.ISSUE_SECURITY_INTRO : m.ISSUE_PAGE_INTRO}</p>
			<InvestigateIssue
				key={`${q}|${apps.join(",")}`}
				workspace={workspace}
				pagePath={path}
				threadId={id}
				prefill={{ question: q.slice(0, 2_000), apps, from: isoOrUndefined(params?.get("from") ?? null), to: isoOrUndefined(params?.get("to") ?? null) }}
				onThread={(next) => router.replace(next ? `${path}?${new URLSearchParams({ id: next }).toString()}` : path, { scroll: false })}
			/>
		</div>
	);
}
